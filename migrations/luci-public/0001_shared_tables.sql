-- LUCI Buyer Edition: the shared tables of the luci-public database. No data from the owner's LUCI.
-- Each account's own tables (u_<account id>_luci_alarms and so on, see tenancy.js) are made on first use.

-- Accounts (owner-lock.js)
CREATE TABLE IF NOT EXISTS luci_users(id TEXT PRIMARY KEY,handle TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'buyer',status TEXT NOT NULL DEFAULT 'active',pin_salt TEXT NOT NULL,pin_hash TEXT NOT NULL,pin_iter INTEGER NOT NULL,pin_version INTEGER NOT NULL DEFAULT 1,fails INTEGER NOT NULL DEFAULT 0,locked_until INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_seen TEXT);
CREATE TABLE IF NOT EXISTS luci_invites(code_hash TEXT PRIMARY KEY,role TEXT NOT NULL DEFAULT 'buyer',note TEXT,created_by TEXT,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,used_by TEXT,used_at TEXT);
-- Server-wide settings (the sign-in signing secret). Each account's own settings live in its own table.
CREATE TABLE IF NOT EXISTS luci_settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT NOT NULL);
-- Which account made each file (tenancy.js), so /files/ links open only that account's files.
CREATE TABLE IF NOT EXISTS luci_file_owners(key TEXT PRIMARY KEY,user_id TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_luci_file_owners_user ON luci_file_owners(user_id);

-- LUCI's shared model list, specialists and identity (admins change these)
CREATE TABLE IF NOT EXISTS luci_models(alias TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS luci_agents(id TEXT PRIMARY KEY,name TEXT NOT NULL,title TEXT,role TEXT,mission TEXT,color TEXT,active INTEGER NOT NULL DEFAULT 1,sort INTEGER NOT NULL DEFAULT 100,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS luci_agent_assignments(agent_id TEXT NOT NULL,kind TEXT NOT NULL,model_name TEXT NOT NULL,fallback_model TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(agent_id,kind));
CREATE TABLE IF NOT EXISTS luci_character_references(name TEXT PRIMARY KEY,object_key TEXT NOT NULL,sort_order INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS luci_reference_assets(asset_id TEXT PRIMARY KEY,bucket_name TEXT NOT NULL,object_key TEXT NOT NULL UNIQUE,title TEXT NOT NULL,category TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',is_canonical INTEGER NOT NULL DEFAULT 0 CHECK (is_canonical IN (0,1)),status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',byte_size INTEGER,etag TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,metadata_json TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS idx_luci_reference_assets_canonical ON luci_reference_assets(is_canonical,status);
CREATE INDEX IF NOT EXISTS idx_luci_reference_assets_category ON luci_reference_assets(category,status);

-- Shared skill library and LUCI's instructions (luci-knowledge.js, luci-instructions.js)
CREATE TABLE IF NOT EXISTS knowledge_items(id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK (kind IN ('skill','wiki','faq','index')),slug TEXT NOT NULL UNIQUE,title TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',content TEXT NOT NULL DEFAULT '',source_type TEXT NOT NULL DEFAULT 'manual',source_uri TEXT,version TEXT NOT NULL DEFAULT '1',status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','draft','archived')),metadata_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_knowledge_items_kind_status ON knowledge_items(kind,status);
CREATE INDEX IF NOT EXISTS idx_knowledge_items_updated ON knowledge_items(updated_at DESC);
CREATE TABLE IF NOT EXISTS knowledge_chunks(id TEXT PRIMARY KEY,item_id TEXT NOT NULL,chunk_index INTEGER NOT NULL,content TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(item_id,chunk_index));
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_item ON knowledge_chunks(item_id,chunk_index);
CREATE TABLE IF NOT EXISTS knowledge_tags(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS knowledge_item_tags(item_id TEXT NOT NULL,tag_id TEXT NOT NULL,PRIMARY KEY(item_id,tag_id));
CREATE INDEX IF NOT EXISTS idx_knowledge_item_tags_tag ON knowledge_item_tags(tag_id,item_id);
CREATE TABLE IF NOT EXISTS knowledge_sources(id TEXT PRIMARY KEY,source_type TEXT NOT NULL,source_uri TEXT NOT NULL UNIQUE,title TEXT NOT NULL DEFAULT '',checksum TEXT,last_seen_at TEXT NOT NULL,metadata_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS knowledge_item_revisions(revision_id TEXT PRIMARY KEY,item_id TEXT,slug TEXT NOT NULL,revision_number INTEGER NOT NULL,operation TEXT NOT NULL CHECK (operation IN ('create','update','delete','restore')),state TEXT NOT NULL CHECK (state IN ('pending_approval','active','rejected','superseded')),before_json TEXT,after_json TEXT,change_reason TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL DEFAULT 'luci',created_at TEXT NOT NULL,reviewed_by TEXT,reviewed_at TEXT,activated_at TEXT,UNIQUE(slug,revision_number));
CREATE INDEX IF NOT EXISTS idx_knowledge_revisions_slug ON knowledge_item_revisions(slug,revision_number DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_revisions_state ON knowledge_item_revisions(state,created_at);
CREATE TABLE IF NOT EXISTS knowledge_schema_migrations(version TEXT PRIMARY KEY,applied_at TEXT NOT NULL);
INSERT OR IGNORE INTO knowledge_schema_migrations(version,applied_at) VALUES('0001_knowledge_base','2026-12-15T00:00:00.000Z');
INSERT OR IGNORE INTO knowledge_schema_migrations(version,applied_at) VALUES('luci-public-0001','2026-12-20T00:00:00.000Z');
