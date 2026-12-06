// 会话列表的筛选参数（微信页从最近会话里挑工作目录时用）。
export type LocalSessionFilter = { query: string; archived: boolean | null };
export type SessionProjectCount = { path: string; count: number };
