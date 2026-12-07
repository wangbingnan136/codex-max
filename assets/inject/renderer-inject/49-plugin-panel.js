  function codexMaxInstalledPlugins(native, inventory) {
    const rows = new Map();
    for (const marketplace of native?.marketplaces || []) {
      for (const plugin of marketplace.plugins || []) {
        if (plugin.installed !== true || !plugin.id || !plugin.name) continue;
        const official = /^openai-(?:bundled|primary-runtime|curated|api-curated)(?:-|$)/.test(marketplace.name || "");
        const row = { key: `native:${plugin.id}`, kind: "native", id: plugin.id, name: plugin.name,
          title: plugin.interface?.displayName || plugin.name, description: plugin.interface?.shortDescription || "",
          source: marketplace.name || "", group: official ? "official" : "custom", enabled: plugin.enabled === true,
          version: plugin.localVersion || plugin.version || "", marketplacePath: marketplace.path, summary: plugin };
        rows.set(row.key, row);
      }
    }
    for (const script of inventory?.scripts || []) {
      if (!script.key || script.source === "builtin") continue;
      const pkg = script.package || {};
      rows.set(`extension:${script.key}`, { key: `extension:${script.key}`, kind:"extension", id:script.key, name:pkg.id||script.name,
        title:script.name||pkg.id||script.key, description:pkg.description||"", source:"codex-max", group:"extensions",
        enabled:script.enabled===true && inventory.enabled!==false, version:pkg.version||"", script });
    }
    return [...rows.values()].sort((a,b)=>a.title.localeCompare(b.title));
  }

  function codexMaxPluginsExtension(ctx) {
    codexMaxUi.style();
    let closeNative = null, lastEditor = null;
    let fallbackClose=()=>{};
    let fallback = null;
    ctx.listen(document,"focusin",event=>{const editor=codexPlusComposerEditorFrom(event.target);if(editor)lastEditor=editor;});
    const nativeTabs = () => [...document.querySelectorAll("[data-app-shell-tabs]")].filter(node=>visibleElement(node) && node.querySelector('[data-app-shell-tab-panel-controller="right"]'));
    function open(host) {
      closeNative?.();
      if(!host?.isConnected){fallback?.open();return;}
      fallback?.close();
      const panel=document.createElement("section");panel.className="cm-plugin-native cm-insights";
      panel.setAttribute("data-codex-plus-ext","builtin:installed-plugins");panel.setAttribute("data-codex-max-plugin-content","");
      panel.setAttribute("aria-label","插件");panel.setAttribute("role","region");
      const close=codexMaxUi.button(codexMaxUi.text("关闭插件","Close plugins"),()=>closeNative?.());
      close.style.cssText="float:right;margin:0 0 8px 8px";panel.appendChild(close);
      const editors=codexPlusComposerActionHosts();
      const position=host.style.position;host.style.position="relative";
      host.setAttribute("data-codex-max-plugin-host","");host.appendChild(panel);
      const clean=codexMaxRenderPlugins(panel,ctx,()=>lastEditor,()=>closeNative?.(),editors);
      closeNative=()=>{clean();panel.remove();host.removeAttribute("data-codex-max-plugin-host");host.style.position=position;closeNative=null;};
      panel.querySelector("input")?.focus();
    }
    function sync() {
      if(codexPlusBackendSettings.enhancementsEnabled===false){closeNative?.();fallback?.();fallback=null;document.querySelectorAll('[data-codex-max-plugin-launcher],[data-codex-max-plugin-tile]').forEach(n=>n.remove());return;}
      if(!fallback)fallback=ctx.registerSidePanel({ title:codexMaxUi.text("插件","Plugins"), icon:"▧", width:440, render:({container,close})=>{fallbackClose=close;return codexMaxRenderPlugins(container,ctx,()=>lastEditor,close);} }, {id:"installed-plugins"});
      for(const tabs of nativeTabs()) {
        if(tabs.querySelector(":scope > [data-codex-max-plugin-launcher]"))continue;
        const bar=document.createElement("div");bar.className="cm-plugin-launcher cm-insights";
        bar.setAttribute("data-codex-max-plugin-launcher","");bar.setAttribute("data-codex-plus-ext","builtin:installed-plugins");
        bar.appendChild(codexMaxUi.button(codexMaxUi.text("插件","Plugins"),()=>{
          if(closeNative){closeNative();return;}
          const active=[...tabs.querySelectorAll('[data-app-shell-tab-panel-controller="right"]')].find(n=>visibleElement(n));
          // 保留原生面板和聊天，只在用户选中的右侧内容宿主上打开可关闭视图。
          open(active?.parentElement);
        }));
        tabs.prepend(bar);
      }
      // 原生空白页（用户截图中的“打开”快捷操作）也提供同一入口。
      const emptyButtons=new Set();
      for(const input of document.querySelectorAll('input[placeholder]')) {
        if(!/搜索文件或输入|Search files or (?:enter|type)/i.test(input.getAttribute("placeholder"))||!visibleElement(input))continue;
        for(let parent=input.parentElement,depth=0;parent&&depth<5;parent=parent.parentElement,depth++){
          const buttons=parent.querySelectorAll("button");
          if([...buttons].some(b=>/^(侧边聊天|Side chat)$/.test(b.textContent.trim()))){buttons.forEach(b=>emptyButtons.add(b));break;}
        }
      }
      for(const button of emptyButtons) {
        if(!/^(侧边聊天|Side chat)$/.test(button.textContent.trim())||!visibleElement(button)||button.closest('[data-codex-plus-ext]'))continue;
        const group=button.parentElement;
        if(!group||group.querySelector("[data-codex-max-plugin-tile]")||![...group.querySelectorAll("button")].some(n=>/^(终端|Terminal)$/.test(n.textContent.trim())))continue;
        const tile=codexMaxUi.button(codexMaxUi.text("插件","Plugins"),()=>open(group.parentElement));
        tile.className=button.className;tile.setAttribute("data-codex-max-plugin-tile","");tile.setAttribute("data-codex-plus-ext","builtin:installed-plugins");
        group.appendChild(tile);
      }
    }
    ctx.onScan(sync,{phase:"deferred"});
    ctx.on("settings/loaded",sync);ctx.on("settings/changed",sync);
    ctx.listen(document,"click",event=>{if(closeNative && event.target.closest?.('[role="tab"]'))closeNative();},true);
    ctx.listen(document,"keydown",event=>{if(event.key==="Escape"){if(closeNative)closeNative();else fallbackClose();}});
    ctx.effect(()=>{sync();return()=>{closeNative?.();fallback?.();fallback=null;document.querySelectorAll('[data-codex-max-plugin-launcher],[data-codex-max-plugin-tile]').forEach(n=>n.remove());};});
  }

  function codexMaxRenderPlugins(container,ctx,currentEditor,close=()=>{},initialEditors=null) {
    codexMaxUi.style();const {escape:e,text:t}=codexMaxUi;
    const root=document.createElement("div");root.className="cm-insights";container.appendChild(root);
    let disposed=false,seq=0,items=[],query="",filter="all",cleanupDetail=null;
    root.innerHTML=`<div class="cm-toolbar"><h2>${t("插件","Plugins")}</h2><button data-refresh>${t("刷新","Refresh")}</button></div><p class="cm-muted">${t("本机已安装 · 官方、自定义与 codex-max 拓展","Installed on this computer · official, custom and codex-max extensions")}</p><div data-status role="status"></div><div data-view></div>`;
    const view=root.querySelector("[data-view]"),status=root.querySelector("[data-status]");
    const identity=editor=>editor.closest('[data-codex-composer-root]')?.querySelector('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id') || editor.closest('[data-app-shell-tab-panel-controller]')?.getAttribute('data-tab-id') || codexPlus.currentSessionId();
    const editorChoices=()=> (initialEditors||codexPlusComposerActionHosts()).filter(({editor})=>editor.isConnected).map(choice=>({...choice,identity:identity(choice.editor)}));
    function use(text,select,editors) {
      const choice=editors[Number(select.value)];
      if(!choice || !choice.editor.isConnected || identity(choice.editor)!==choice.identity || !editorChoices().some(x=>x.editor===choice.editor)){status.textContent=t("目标聊天输入框已变化，请关闭插件面板后重新打开。","The target composer changed. Close and reopen Plugins.");return;}
      const editor=choice.editor;
      close();
      if(!editor.isConnected || !visibleElement(editor)){codexPlus.toast(t("目标聊天已变化，未填入草稿。","The target chat changed; draft was not modified."),{type:"warn"});return;}
      editor.focus();
      if(editor.tagName==="TEXTAREA")editor.setSelectionRange(editor.value.length,editor.value.length);
      else {const selection=window.getSelection(),range=document.createRange();range.selectNodeContents(editor);range.collapse(false);selection.removeAllRanges();selection.addRange(range);}
      if(!codexPlusInsertComposerText(editor,` ${text} `)) {status.textContent=t("无法填入输入框，请复制下面的提示词。","Cannot insert text. Copy the prompt below.");return;}
      codexPlus.toast(t("已填入带插件链接的草稿，检查后发送。","Added a draft with the plugin link. Review before sending."));
    }
    function drawList() {
      cleanupDetail?.();cleanupDetail=null;seq++;
      view.innerHTML=`<div class="cm-toolbar"><input data-search placeholder="${t("搜索已安装插件","Search installed plugins")}" aria-label="${t("搜索已安装插件","Search installed plugins")}" style="flex:1"><select data-filter aria-label="${t("来源筛选","Filter source")}">${[["all",t("全部","All")],["official",t("官方","Official")],["custom",t("自定义","Custom")],["extensions",t("codex-max 拓展","codex-max extensions")]].map(([id,label])=>`<option value="${id}">${label}</option>`).join("")}</select></div><div data-list class="cm-list"></div>`;
      const list=view.querySelector("[data-list]"),search=view.querySelector("[data-search]"),select=view.querySelector("[data-filter]");search.value=query;select.value=filter;
      const render=()=>{
        const rows=items.filter(p=>(filter==="all"||p.group===filter)&&`${p.title} ${p.name} ${p.description} ${p.source}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
        list.textContent="";
        for(const p of rows){const b=document.createElement("button");b.type="button";b.className="cm-plugin";b.innerHTML=`<span class="cm-plugin-icon" aria-hidden="true">${e(p.title[0]||"◇")}</span><span class="cm-plugin-copy"><strong>${e(p.title)}</strong><small>${e(p.description||p.source)}</small></span><span class="cm-badge">${p.enabled?t("已启用","Enabled"):t("已停用","Disabled")}</span>`;b.addEventListener("click",()=>showDetail(p));list.appendChild(b);}
        if(!rows.length){const p=document.createElement("p");p.className="cm-muted";p.textContent=t("没有匹配的已安装插件","No matching installed plugins");list.appendChild(p);}
      };
      search.addEventListener("input",()=>{query=search.value;render();});select.addEventListener("change",()=>{filter=select.value;render();});render();
    }
    async function showDetail(item) {
      cleanupDetail?.();cleanupDetail=null;const id=++seq;
      view.textContent="";view.appendChild(codexMaxUi.button(t("返回插件列表","Back to plugins"),drawList));
      const detail=document.createElement("div");detail.style.marginTop="18px";view.appendChild(detail);
      detail.innerHTML=`<h2>${e(item.title)}</h2><p class="cm-muted">${e(item.source)} ${e(item.version)} · ${item.enabled?t("已启用","Enabled"):t("已停用","Disabled")}</p><p class="cm-detail">${e(item.description)}</p><div data-detail-body>${t("读取详情…","Loading details…")}</div>`;
      try {
        const result=item.kind==="native"?await codexMaxUi.native("plugin/read",{pluginName:item.name,marketplacePath:item.marketplacePath}):null;
        if(disposed||seq!==id)return;
        const p=result?.plugin,area=detail.querySelector("[data-detail-body]");area.textContent="";
        const description=p?.summary?.interface?.longDescription||p?.description||item.description;
        detail.querySelector(".cm-detail").textContent=description;
        if(item.kind==="extension") {
          const panels=[...codexPlusRegistry.pages.values(),...codexPlusRegistry.sidePanels.values()].filter(x=>x.scriptKey===item.id);
          for(const panel of panels){area.appendChild(codexMaxUi.button(`${t("打开","Open")} ${panel.title||item.title}`,()=>{cleanupDetail?.();cleanupDetail=null;area.textContent="";const r=runCodexPlusExtensionCallback(item.id,"installedPlugin.render",()=>panel.render({container:area,close:()=>showDetail(item),script:item.id}));if(r.ok&&typeof r.value==="function")cleanupDetail=r.value;}));}
          const note=document.createElement("p");note.className="cm-muted";note.textContent=panels.length?t("此处使用拓展已注册的界面。","Uses the extension’s registered interface."):t("此拓展没有独立界面；启用后在原有位置生效。可在 codex-max 设置中管理。","This extension runs in its original location and has no separate interface. Manage it in codex-max settings.");area.appendChild(note);return;
        }
        const choices=editorChoices();const select=document.createElement("select");select.setAttribute("aria-label",t("使用插件的目标聊天","Target chat"));select.style.maxWidth="100%";
        choices.forEach(({editor},i)=>{const option=document.createElement("option");option.value=String(i);option.textContent=editor.closest('[data-app-shell-tab-panel-controller="right"]')?.getAttribute("aria-label")||t("主聊天","Main chat");select.appendChild(option);if(editor===currentEditor())select.value=String(i);});area.appendChild(select);
        const mention=`[@${item.title.replace(/[\[\]()]/g,"")}](plugin://${encodeURIComponent(item.id).replace(/%40/g,"@")})`;
        const action=(label,prompt)=>{const b=codexMaxUi.button(label,()=>use(prompt,select,choices));b.disabled=!item.enabled||!choices.length;return b;};
        const actions=document.createElement("div");actions.className="cm-actions";actions.style.margin="12px 0";actions.appendChild(action(t("在聊天中使用","Use in chat"),mention));area.appendChild(actions);
        if(!choices.length||!item.enabled){const note=document.createElement("p");note.className="cm-muted";note.textContent=t("需有可编辑的聊天输入框，且插件已启用。","Requires an available composer and an enabled plugin.");area.appendChild(note);}
        const prompts=p?.summary?.interface?.defaultPrompt||[];
        for(const prompt of (Array.isArray(prompts)?prompts:[prompts]).filter(v=>typeof v==="string"&&v.trim()).slice(0,8)){const block=document.createElement("div");block.className="cm-skill";const text=document.createElement("p");text.textContent=prompt;block.append(text,action(t("使用这条提示词","Use this prompt"),`${mention} ${prompt}`));area.appendChild(block);}
        for(const skill of p?.skills||[]){const block=document.createElement("div");block.className="cm-skill";block.innerHTML=`<strong>${e(skill.interface?.displayName||skill.name)}</strong><p class="cm-muted">${e(skill.description||skill.shortDescription||"")}</p>`;const prompt=skill.interface?.defaultPrompt||`$${skill.name}`;block.appendChild(action(t("使用技能","Use skill"),`${mention} ${prompt}`));area.appendChild(block);}
        for(const [label,values]of [[t("MCP 服务","MCP servers"),p?.mcpServers],[t("应用","Apps"),p?.apps],[t("Hooks","Hooks"),p?.hooks]]){if(!Array.isArray(values)||!values.length)continue;const line=document.createElement("p");line.className="cm-muted";line.textContent=`${label}: ${values.map(x=>typeof x==="string"?x:(x.name||x.id||x.event||t("已配置","Configured"))).join(", ")}`;area.appendChild(line);}
      }catch(error){if(!disposed&&seq===id){const area=detail.querySelector("[data-detail-body]");area.textContent=String(error?.message||error);area.className="cm-note";}}
    }
    async function refresh(){const id=++seq;root.querySelector("[data-refresh]").disabled=true;status.textContent=t("读取已安装插件…","Reading installed plugins…");try{
      const [native,custom]=await Promise.allSettled([codexMaxUi.native("plugin/installed",{}),ctx.call("/user-scripts/list",{})]);if(disposed||id!==seq)return;
      items=codexMaxInstalledPlugins(native.status==="fulfilled"?native.value:null,custom.status==="fulfilled"?custom.value:null);
      const failures=[native,custom].filter(r=>r.status==="rejected").map(r=>String(r.reason?.message||r.reason));
      const loads=native.status==="fulfilled"?native.value.marketplaceLoadErrors||[]:[];
      status.className=failures.length||loads.length?"cm-note":"cm-muted";
      status.textContent=`${items.length} ${t("个已安装插件","installed plugins")}${failures.length||loads.length?` · ${t("列表不完整，请重试","Partial list; retry")}\n${failures.join("\n")}`:""}`;drawList();
    }catch(error){if(!disposed)status.textContent=String(error?.message||error);}finally{if(!disposed)root.querySelector("[data-refresh]").disabled=false;}}
    root.querySelector("[data-refresh]").addEventListener("click",refresh);void refresh();
    return()=>{disposed=true;seq++;cleanupDetail?.();root.remove();};
  }
