/**
 * @description chats.sqlite 的 v1 冻结建库 SQL，供自检建立迁移起点。
 */
export const CHATS_BASELINE_SQL = `
CREATE TABLE IF NOT EXISTS chat_sessions(
  id text PRIMARY KEY,
  title text NOT NULL,
  agent_id text NOT NULL,
  acp_session_id text,
  cwd text NOT NULL,
  paper_id text,
  file_name text,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages(
  id text NOT NULL,
  session_id text NOT NULL,
  seq integer NOT NULL,
  role text NOT NULL,
  text text NOT NULL,
  tool_call_id text,
  output text,
  started_at integer,
  dur integer,
  created_at text NOT NULL,
  PRIMARY KEY(session_id, seq),
  FOREIGN KEY(session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
);
`
