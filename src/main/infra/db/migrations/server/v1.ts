/**
 * @description server.sqlite 的 v1 冻结建库 SQL，供自检建立迁移起点。
 */
export const SERVER_BASELINE_SQL = `
CREATE TABLE IF NOT EXISTS items(
  id text PRIMARY KEY,
  type text NOT NULL,
  created_at text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS venues(
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS venues_name_unique ON venues(name);
CREATE TABLE IF NOT EXISTS papers(
  id text PRIMARY KEY,
  title text,
  authors text,
  year integer,
  month integer,
  day integer,
  venue_id text,
  abstract text,
  doi text,
  volume text,
  issue text,
  pages text,
  url text,
  comment text,
  bibtex text,
  progress real DEFAULT 0,
  progress_source text NOT NULL DEFAULT 'auto',
  pinned integer NOT NULL DEFAULT 0,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(id) REFERENCES items(id) ON DELETE CASCADE,
  FOREIGN KEY(venue_id) REFERENCES venues(id)
);
CREATE INDEX IF NOT EXISTS idx_papers_venue ON papers(venue_id);
CREATE TABLE IF NOT EXISTS attachments(
  id text PRIMARY KEY,
  item_id text NOT NULL,
  ext text NOT NULL,
  file_name text NOT NULL,
  created_at text,
  is_main integer NOT NULL DEFAULT 0,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_attachments_item ON attachments(item_id);
CREATE TABLE IF NOT EXISTS attachment_outlines(
  attachment_id text PRIMARY KEY,
  nodes text NOT NULL,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS annotations(
  id text PRIMARY KEY,
  attachment_id text NOT NULL,
  page integer NOT NULL,
  color text,
  comment text,
  segments text,
  kind text NOT NULL DEFAULT 'highlight',
  style text,
  created_at text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_annotations_attachment ON annotations(attachment_id);
CREATE TABLE IF NOT EXISTS annotation_card_layouts(
  attachment_id text NOT NULL,
  page integer NOT NULL,
  card_order text NOT NULL,
  updated_at text,
  PRIMARY KEY(attachment_id, page),
  FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS figures(
  id text PRIMARY KEY,
  paper_id text NOT NULL,
  attachment_id text NOT NULL,
  page integer NOT NULL,
  kind text NOT NULL,
  num integer NOT NULL,
  caption text,
  file text NOT NULL,
  created_at text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(paper_id) REFERENCES papers(id) ON DELETE CASCADE,
  FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_figures_paper ON figures(paper_id);
CREATE TABLE IF NOT EXISTS formulas(
  id text PRIMARY KEY,
  paper_id text NOT NULL,
  attachment_id text NOT NULL,
  page integer NOT NULL,
  num integer NOT NULL,
  latex text NOT NULL,
  created_at text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(paper_id) REFERENCES papers(id) ON DELETE CASCADE,
  FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_formulas_paper ON formulas(paper_id);
CREATE TABLE IF NOT EXISTS formula_regions(
  formula_id text PRIMARY KEY,
  x1 real NOT NULL,
  y1 real NOT NULL,
  x2 real NOT NULL,
  y2 real NOT NULL,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(formula_id) REFERENCES formulas(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS paper_refs(
  id text PRIMARY KEY,
  attachment_id text NOT NULL,
  paper_id text,
  num text NOT NULL,
  page integer NOT NULL,
  raw text NOT NULL,
  created_at text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
  FOREIGN KEY(paper_id) REFERENCES papers(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_paper_refs_attachment ON paper_refs(attachment_id, num);
CREATE INDEX IF NOT EXISTS idx_paper_refs_paper ON paper_refs(paper_id);
CREATE TABLE IF NOT EXISTS settings(
  key text PRIMARY KEY,
  value text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tags(
  id text PRIMARY KEY,
  parent_id text,
  name text NOT NULL,
  color text,
  created_at text,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(parent_id) REFERENCES tags(id)
);
CREATE TABLE IF NOT EXISTS item_tags(
  item_id text NOT NULL,
  tag_id text NOT NULL,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  PRIMARY KEY(item_id, tag_id),
  FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE,
  FOREIGN KEY(tag_id) REFERENCES tags(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_id);
CREATE TABLE IF NOT EXISTS venue_tags(
  venue_id text NOT NULL,
  tag_id text NOT NULL,
  PRIMARY KEY(venue_id, tag_id),
  FOREIGN KEY(venue_id) REFERENCES venues(id) ON DELETE CASCADE,
  FOREIGN KEY(tag_id) REFERENCES tags(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_venue_tags_tag ON venue_tags(tag_id);
CREATE TABLE IF NOT EXISTS venue_easyscholar(
  venue_id text PRIMARY KEY,
  publication_name text NOT NULL,
  updated_at text NOT NULL,
  FOREIGN KEY(venue_id) REFERENCES venues(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS venue_easyscholar_metrics(
  venue_id text NOT NULL,
  metric text NOT NULL,
  value text NOT NULL,
  tag_id text NOT NULL,
  taken_over_value text,
  PRIMARY KEY(venue_id, metric),
  FOREIGN KEY(venue_id) REFERENCES venue_easyscholar(venue_id) ON DELETE CASCADE,
  FOREIGN KEY(tag_id) REFERENCES tags(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_venue_easyscholar_metrics_tag ON venue_easyscholar_metrics(tag_id);
CREATE TABLE IF NOT EXISTS groups(
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at text,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS groups_name_unique ON groups(name);
CREATE TABLE IF NOT EXISTS item_groups(
  item_id text NOT NULL,
  group_id text NOT NULL,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  PRIMARY KEY(item_id, group_id),
  FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE,
  FOREIGN KEY(group_id) REFERENCES groups(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_item_groups_group ON item_groups(group_id);
CREATE TABLE IF NOT EXISTS reading_trace(
  item_id text PRIMARY KEY,
  trace text NOT NULL DEFAULT '{}',
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(item_id) REFERENCES papers(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS wordbook(
  id text PRIMARY KEY,
  text text NOT NULL,
  meaning text NOT NULL DEFAULT '',
  created_at text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS wordbook_text ON wordbook(text);
CREATE TABLE IF NOT EXISTS feeds(
  id text PRIMARY KEY,
  title text NOT NULL,
  url text NOT NULL,
  enabled integer NOT NULL DEFAULT 1,
  created_at text,
  last_fetched_at text,
  last_error text,
  etag text,
  last_modified text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS feeds_url_unique ON feeds(url);
CREATE TABLE IF NOT EXISTS feed_items(
  id text PRIMARY KEY,
  feed_id text NOT NULL,
  guid text NOT NULL,
  title text,
  authors text,
  summary text,
  url text,
  published_at text,
  fetched_at text NOT NULL,
  unread integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'inbox',
  paper_id text,
  updated_at text,
  deleted integer NOT NULL DEFAULT 0,
  FOREIGN KEY(feed_id) REFERENCES feeds(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS feed_items_feed_guid_unique ON feed_items(feed_id, guid);
CREATE INDEX IF NOT EXISTS idx_feed_items_feed ON feed_items(feed_id);
CREATE INDEX IF NOT EXISTS idx_feed_items_unread ON feed_items(unread);
CREATE TABLE IF NOT EXISTS sync_conflict_commit(
  slot integer PRIMARY KEY,
  resolution_id text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tags_parent_name_unique ON tags(COALESCE(parent_id, ''), name);
CREATE UNIQUE INDEX IF NOT EXISTS attachments_one_main_per_item ON attachments(item_id) WHERE is_main = 1;
CREATE UNIQUE INDEX IF NOT EXISTS attachments_item_file_unique ON attachments(item_id, file_name);
CREATE VIEW IF NOT EXISTS effective_paper_tag_memberships AS
    SELECT item_id, tag_id, rowid AS manual_order FROM item_tags WHERE deleted = 0
    UNION ALL
    SELECT p.id, vt.tag_id, NULL
    FROM papers p
    JOIN venues v ON v.id = p.venue_id
    JOIN venue_tags vt ON vt.venue_id = v.id
    WHERE p.deleted = 0 AND v.deleted = 0
      AND NOT EXISTS (
        SELECT 1 FROM item_tags it WHERE it.item_id = p.id AND it.tag_id = vt.tag_id AND it.deleted = 0
      )
    UNION ALL
    SELECT DISTINCT p.id, m.tag_id, NULL
    FROM papers p
    JOIN venues v ON v.id = p.venue_id
    JOIN venue_easyscholar r ON r.venue_id = v.id AND r.publication_name = v.name
    JOIN venue_easyscholar_metrics m ON m.venue_id = r.venue_id
    WHERE p.deleted = 0 AND v.deleted = 0 AND m.taken_over_value IS NOT m.value
      AND NOT EXISTS (
        SELECT 1 FROM item_tags it WHERE it.item_id = p.id AND it.tag_id = m.tag_id AND it.deleted = 0
      )
      AND NOT EXISTS (
        SELECT 1 FROM venue_tags vt WHERE vt.venue_id = v.id AND vt.tag_id = m.tag_id
      );
`
