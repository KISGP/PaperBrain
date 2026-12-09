/**
 * @description local.sqlite 的 v1 冻结建库 SQL，供自检建立迁移起点。
 */
export const LOCAL_BASELINE_SQL = `
CREATE TABLE IF NOT EXISTS extract_tasks(
  id text PRIMARY KEY,
  kind text NOT NULL,
  paper_id text,
  attachment_id text,
  pdf_path text NOT NULL,
  priority integer NOT NULL DEFAULT 0,
  seq integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  result_count integer,
  outputs text,
  created_at text NOT NULL,
  started_at text,
  finished_at text
);
CREATE INDEX IF NOT EXISTS idx_extract_tasks_state ON extract_tasks(state, priority, created_at);
CREATE TABLE IF NOT EXISTS layout_page_cache(
  id text PRIMARY KEY,
  attachment_id text NOT NULL,
  model text NOT NULL,
  page integer NOT NULL,
  boxes text NOT NULL,
  created_at text
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_layout_cache_page ON layout_page_cache(attachment_id, model, page);
CREATE TABLE IF NOT EXISTS translation_cache(
  id text PRIMARY KEY,
  engine text NOT NULL,
  params text NOT NULL,
  src text NOT NULL,
  tgt text NOT NULL,
  created_at text
);
CREATE UNIQUE INDEX IF NOT EXISTS translation_cache_key ON translation_cache(engine, params, src);
CREATE TABLE IF NOT EXISTS paper_glossary(
  id text PRIMARY KEY,
  paper_id text NOT NULL,
  src text NOT NULL,
  tgt text NOT NULL,
  created_at text
);
CREATE UNIQUE INDEX IF NOT EXISTS paper_glossary_key ON paper_glossary(paper_id, src);
CREATE INDEX IF NOT EXISTS idx_paper_glossary_paper ON paper_glossary(paper_id);
CREATE TABLE IF NOT EXISTS search_cache(
  source text NOT NULL,
  query text NOT NULL,
  filters text NOT NULL,
  cursor text NOT NULL,
  per_page integer NOT NULL,
  items text NOT NULL,
  has_more integer NOT NULL,
  next text,
  fetched_at integer NOT NULL,
  PRIMARY KEY(source, query, filters, cursor, per_page)
);
CREATE TABLE IF NOT EXISTS latex_overleaf_bindings(
  paper_id text NOT NULL,
  workspace_root text NOT NULL,
  project_id text NOT NULL,
  project_name text NOT NULL,
  baseline text NOT NULL DEFAULT '{}',
  last_synced_at text,
  PRIMARY KEY(paper_id, workspace_root)
);
CREATE TABLE IF NOT EXISTS latex_overleaf_runs(
  id integer PRIMARY KEY,
  paper_id text NOT NULL,
  workspace_root text NOT NULL,
  project_id text NOT NULL,
  started_at text NOT NULL,
  finished_at text,
  status text NOT NULL,
  error text
);
CREATE INDEX IF NOT EXISTS idx_latex_overleaf_runs_scope ON latex_overleaf_runs(paper_id, workspace_root);
CREATE TABLE IF NOT EXISTS latex_overleaf_sync_files(
  id integer PRIMARY KEY,
  run_id integer NOT NULL,
  path text NOT NULL,
  action text NOT NULL,
  status text NOT NULL,
  detail text,
  FOREIGN KEY(run_id) REFERENCES latex_overleaf_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_latex_overleaf_sync_files_run ON latex_overleaf_sync_files(run_id);
CREATE TABLE IF NOT EXISTS settings(
  key text PRIMARY KEY,
  value text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0
);
`
