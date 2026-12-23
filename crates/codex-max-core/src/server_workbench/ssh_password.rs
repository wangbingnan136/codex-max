//! 单次密码登录。密码不属于 SSH 配置，也不经 argv、环境变量或文件传递。
//! OpenSSH 回调本程序时，以仅本次有效的随机令牌从本机取一次密码。
use super::{SshHostUpsertRequest, default_ssh_config_path, upsert_ssh_config_text};
use crate::server_panel::{self, RemoteStats, run_with_timeout};
use anyhow::{Context, Result, bail};
use serde::Deserialize;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use uuid::Uuid;

const CALLBACK: &str = "CODEX_MAX_SSH_ASKPASS";
const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SaveRequest {
    #[serde(flatten)]
    pub host: SshHostUpsertRequest,
    #[serde(default)]
    password: String,
    #[serde(default)]
    pub install_key: bool,
    #[serde(default)]
    trust_fingerprint: String,
}

pub(super) enum Login {
    UseConfig,
    Confirm(String),
    Password(Option<RemoteStats>),
}

fn prompt_kind(prompt: &str) -> Option<&str> {
    if prompt.trim_end().ends_with("'s password:") && !prompt.contains(['\n', '\r']) {
        return Some("password");
    }
    if !prompt.contains("Are you sure you want to continue connecting") {
        return None;
    }
    // 不同 OpenSSH 版本分别使用 "is SHA256:…." 和 "is: SHA256:…"。
    let fingerprint = prompt
        .lines()
        .find_map(|line| line.split_once(" key fingerprint is"))?
        .1
        .trim_start_matches(':')
        .trim()
        .trim_end_matches('.');
    let digest = fingerprint.strip_prefix("SHA256:")?;
    (digest.len() == 43
        && digest
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+/".contains(&c)))
    .then_some(fingerprint)
}

/// OpenSSH 的 SSH_ASKPASS 回调必须先于 GUI、日志和单实例锁执行。
pub fn askpass_exit_code() -> Option<i32> {
    let callback = std::env::var_os(CALLBACK)?;
    let answer = || -> Option<()> {
        let (port, token) = callback.to_str()?.split_once(':')?;
        let prompt = std::env::args_os().nth(1)?;
        let kind = prompt_kind(prompt.to_str()?)?;
        let mut stream =
            TcpStream::connect((Ipv4Addr::LOCALHOST, port.parse::<u16>().ok()?)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
        write!(stream, "{token}:{kind}").ok()?;
        stream.shutdown(Shutdown::Write).ok()?;
        let mut reply = Vec::new();
        stream.take(4097).read_to_end(&mut reply).ok()?;
        if reply.is_empty() {
            return None;
        }
        std::io::stdout().write_all(&reply).ok()
    };
    Some(if answer().is_some() { 0 } else { 1 })
}

fn read_callback(stream: &TcpStream) -> std::io::Result<String> {
    // macOS 上 accept 的连接继承监听器的非阻塞模式；子进程刚连上时消息可能还没发完。
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_millis(500)))?;
    stream.set_write_timeout(Some(Duration::from_millis(500)))?;
    let mut request = String::new();
    stream.take(128).read_to_string(&mut request)?;
    Ok(request)
}

#[test]
fn callback_waits_for_the_complete_prompt_on_a_nonblocking_socket() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (server, _) = listener.accept().unwrap();
    server.set_nonblocking(true).unwrap();
    client.write_all(b"fixture:").unwrap();
    let writer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(25));
        client.write_all(b"password").unwrap();
        client.shutdown(Shutdown::Write).unwrap();
    });
    assert_eq!(read_callback(&server).unwrap(), "fixture:password");
    writer.join().unwrap();
}

impl SaveRequest {
    pub(super) fn login(&mut self) -> Result<Login> {
        if self.password.is_empty() {
            if self.install_key {
                bail!("配置免密登录需要 SSH 登录密码");
            }
            return Ok(Login::UseConfig);
        }
        if self.password.len() > 1023 || self.password.contains(['\r', '\n', '\0']) {
            bail!("SSH 密码过长或含有换行、空字符");
        }
        let config = default_ssh_config_path()?;
        let ssh_dir = config.parent().context("找不到 SSH 配置目录")?;
        let existing = match fs::read_to_string(&config) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(err) => return Err(err.into()),
        };
        // 先校验别名、地址与冲突。密码只发往表单指定的直连目标，不能被 Host * 或跳板机截走。
        upsert_ssh_config_text(&existing, &self.host)?;
        let hostname = self.host.hostname.trim();
        if !super::is_safe_ssh_host(hostname) || hostname.contains('@') {
            bail!("请单独填写 SSH 服务器地址和用户名");
        }
        fs::create_dir_all(ssh_dir)?;
        let mut command = self.direct_command(ssh_dir, None);
        let install = if self.install_key {
            let install = key_install_command(ssh_dir, &self.host.identity)?;
            command.arg(&install.script);
            Some(install)
        } else {
            command.arg(if self.host.test_after_save {
                server_panel::stats_script()
            } else {
                "true"
            });
            None
        };
        let (run, sent, confirm) = self.run_with_askpass(command)?;
        if let Some(fingerprint) = confirm {
            return Ok(Login::Confirm(fingerprint));
        }
        if run.timed_out {
            bail!("SSH 连接超时，请检查服务器地址和端口");
        }
        // 远端 banner 和错误文本均不回传，防止反射密码。
        if !run.success || !sent {
            let err = String::from_utf8_lossy(&run.stderr).to_ascii_lowercase();
            if err.contains("host key verification failed")
                || err.contains("host identification has changed")
            {
                bail!("服务器指纹校验失败，请核对主机身份后再连接");
            }
            if err.contains("permission denied") {
                bail!("SSH 登录失败，请检查用户名、密码及服务器是否允许密码登录");
            }
            if err.contains("connection refused") || err.contains("could not resolve hostname") {
                bail!("无法连接 SSH 服务器，请检查主机地址和端口");
            }
            if sent && self.install_key {
                bail!("未能配置免密登录，请检查密码及远端 ~/.ssh 权限");
            }
            bail!("SSH 密码登录失败，请检查地址、端口及服务器是否支持直连密码登录");
        }
        if let Some(install) = install {
            // 远端可能已写入公钥。即使校验失败也保留配对的私钥，但不能覆盖原配置。
            if let Some(dir) = install.generated {
                let path = dir.keep();
                self.host.identity = format!(
                    "~/.ssh/{}/id_ed25519",
                    path.file_name().unwrap().to_string_lossy()
                );
            }
            let mut verify = self.direct_command(ssh_dir, Some(&install.path));
            verify.arg("true");
            if !run_with_timeout(verify, TIMEOUT).is_ok_and(|run| run.success) {
                bail!(
                    "服务器可能已添加公钥，但指定密钥免密验证未通过。原配置未修改，私钥保留在 {}。",
                    self.host.identity
                );
            }
            return Ok(Login::UseConfig);
        }
        let output = String::from_utf8_lossy(&run.stdout);
        let stats = (self.host.test_after_save && output.contains("__CMX_MEM__"))
            .then(|| server_panel::parse_remote_stats(&output));
        Ok(Login::Password(stats))
    }

    // 两次认证都直连同一个目标。不能让 SSH 配置、连接复用或代理中的其他密钥代替本次密钥。
    fn direct_command(&self, ssh_dir: &Path, key: Option<&Path>) -> Command {
        let mut command = Command::new("ssh");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(crate::windows_create_no_window());
        }
        command
            .stdin(Stdio::null())
            .args([
                "-F",
                "none",
                "-T",
                "-o",
                "ConnectTimeout=7",
                "-o",
                "FingerprintHash=sha256",
            ])
            .arg("-o")
            .arg(format!(
                "UserKnownHostsFile=\"{}\"",
                ssh_dir.join("known_hosts").display()
            ))
            .arg("-p")
            .arg(self.host.port.unwrap_or(22).to_string());
        if !self.host.user.trim().is_empty() {
            command.arg("-l").arg(self.host.user.trim());
        }
        if let Some(key) = key {
            command
                .args([
                    "-o",
                    "StrictHostKeyChecking=yes",
                    "-o",
                    "BatchMode=yes",
                    "-o",
                    "PreferredAuthentications=publickey",
                    "-o",
                    "IdentitiesOnly=yes",
                    "-o",
                    "IdentityAgent=none",
                    "-i",
                ])
                .arg(key);
        } else {
            command.args([
                "-o",
                "StrictHostKeyChecking=ask",
                "-o",
                "PreferredAuthentications=password",
                "-o",
                "NumberOfPasswordPrompts=1",
            ]);
        }
        command.arg("--").arg(self.host.hostname.trim());
        command
    }

    fn run_with_askpass(
        &self,
        mut command: Command,
    ) -> Result<(server_panel::RawRun, bool, Option<String>)> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let token = Uuid::new_v4().to_string();
        command
            .env("SSH_ASKPASS", std::env::current_exe()?)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("DISPLAY", "codex-max:0")
            .env(
                CALLBACK,
                format!("{}:{token}", listener.local_addr()?.port()),
            );
        let mut sent = false;
        let mut confirm = None;
        let run = std::thread::scope(|scope| -> Result<_> {
            let ssh = scope.spawn(move || run_with_timeout(command, TIMEOUT));
            while !ssh.is_finished() {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let Ok(request) = read_callback(&stream) else {
                            continue;
                        };
                        let Some((nonce, kind)) = request.split_once(':') else {
                            continue;
                        };
                        if nonce != token || sent || confirm.is_some() {
                            continue;
                        }
                        if kind == "password" {
                            sent = true;
                            stream.write_all(self.password.as_bytes())?;
                        } else if kind.starts_with("SHA256:") {
                            if kind == self.trust_fingerprint {
                                stream.write_all(b"yes")?;
                            } else {
                                confirm = Some(kind.to_owned());
                            }
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(e) => return Err(e.into()),
                }
            }
            Ok(ssh
                .join()
                .map_err(|_| anyhow::anyhow!("SSH 子进程异常"))??)
        })?;
        Ok((run, sent, confirm))
    }
}

fn keygen_command() -> Command {
    let mut command = Command::new("ssh-keygen");
    command.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(crate::windows_create_no_window());
    }
    command
}

struct KeyInstall {
    script: String,
    path: PathBuf,
    generated: Option<tempfile::TempDir>,
}

fn key_install_command(ssh_dir: &Path, identity: &str) -> Result<KeyInstall> {
    let mut generated = None;
    let path = if identity.trim().is_empty() {
        let dir = tempfile::Builder::new()
            .prefix("codex-max-")
            .tempdir_in(ssh_dir)?;
        let path = dir.path().join("id_ed25519");
        let mut keygen = keygen_command();
        keygen
            .args(["-q", "-t", "ed25519", "-N", "", "-C", "codex-max", "-f"])
            .arg(&path);
        if !run_with_timeout(keygen, TIMEOUT)?.success {
            bail!("无法生成专用 SSH 密钥");
        }
        generated = Some(dir);
        path
    } else if let Some(tail) = identity.trim().strip_prefix("~/") {
        ssh_dir.parent().context("找不到用户目录")?.join(tail)
    } else {
        let path = PathBuf::from(identity.trim());
        if !path.is_absolute() {
            bail!("添加公钥时请使用绝对路径或以 ~/ 开头的私钥路径");
        }
        path
    };
    // 只从本机私钥导出公钥，绝不上传用户指定文件的原文。
    let mut keygen = keygen_command();
    keygen.args(["-y", "-P", "", "-f"]).arg(&path);
    let output = run_with_timeout(keygen, TIMEOUT)?;
    if !output.success {
        bail!("无法读取指定密钥的公钥，请检查路径或留空以新建专用密钥");
    }
    let public = String::from_utf8(output.stdout)?;
    let mut fields = public.split_whitespace();
    let (Some(kind), Some(data)) = (fields.next(), fields.next()) else {
        bail!("无效的 SSH 公钥");
    };
    let key = server_panel::shell_quote(&format!("{kind} {data}"));
    let script = format!(
        r#"set -e
umask 077
cd "$HOME"
mkdir -p .ssh
touch .ssh/authorized_keys
key={key}
if ! grep -qF "$key" .ssh/authorized_keys; then
  printf '\n%s\n' "$key" >> .ssh/authorized_keys
fi"#
    );
    Ok(KeyInstall {
        script,
        path,
        generated,
    })
}
