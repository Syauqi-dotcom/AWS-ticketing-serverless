const { randomUUID } = require('crypto');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tickets (
  ticketId    CHAR(36)     NOT NULL,
  ticketNo    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  title       VARCHAR(255) NOT NULL,
  description TEXT         NULL,
  priority    ENUM('low','medium','high')         NOT NULL DEFAULT 'medium',
  status      ENUM('open','in_progress','closed') NOT NULL DEFAULT 'open',
  createdAt   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (ticketId),
  UNIQUE KEY uq_ticketNo (ticketNo)
)`;

// Tables created before ticketNo existed get the column, numbered in the order the
// tickets were reported, then switched to AUTO_INCREMENT so new tickets continue the count.
async function addTicketNo(pool) {
  const [cols] = await pool.query(
    "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'ticketNo'"
  );
  if (cols.length) return;
  await pool.query('ALTER TABLE tickets ADD COLUMN ticketNo INT UNSIGNED NULL AFTER ticketId, ADD UNIQUE KEY uq_ticketNo (ticketNo)');
  const [rows] = await pool.query('SELECT ticketId FROM tickets ORDER BY createdAt, ticketId');
  for (let i = 0; i < rows.length; i++) {
    await pool.execute('UPDATE tickets SET ticketNo = ? WHERE ticketId = ?', [i + 1, rows[i].ticketId]);
  }
  await pool.query('ALTER TABLE tickets MODIFY ticketNo INT UNSIGNED NOT NULL AUTO_INCREMENT');
}

// Only these column names may appear in a dynamic UPDATE.
const UPDATABLE = ['title', 'description', 'priority', 'status'];

function mysqlRepository(pool) {
  async function get(id) {
    const [rows] = await pool.execute('SELECT * FROM tickets WHERE ticketId = ?', [id]);
    return rows[0] || null;
  }

  return {
    async init() {
      await pool.query(SCHEMA);
      await addTicketNo(pool);
    },

    async ping() {
      await pool.query('SELECT 1');
    },

    get,

    // Newest first, capped so one request can never return an unbounded table.
    async list({ status } = {}) {
      const [rows] = status
        ? await pool.execute(
            'SELECT * FROM tickets WHERE status = ? ORDER BY ticketNo DESC LIMIT 200',
            [status]
          )
        : await pool.query('SELECT * FROM tickets ORDER BY ticketNo DESC LIMIT 200');
      return rows;
    },

    async create(fields) {
      const ticketId = randomUUID();
      await pool.execute(
        'INSERT INTO tickets (ticketId, title, description, priority, status) VALUES (?, ?, ?, ?, ?)',
        [ticketId, fields.title, fields.description, fields.priority, fields.status]
      );
      return get(ticketId);
    },

    async update(id, fields) {
      const cols = UPDATABLE.filter(c => c in fields);
      const [result] = await pool.execute(
        `UPDATE tickets SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE ticketId = ?`,
        [...cols.map(c => fields[c]), id]
      );
      // affectedRows counts matched rows for mysql2 by default (CLIENT_FOUND_ROWS),
      // so an update that sets identical values still returns the ticket.
      return result.affectedRows === 0 ? null : get(id);
    },

    async remove(id) {
      const [result] = await pool.execute('DELETE FROM tickets WHERE ticketId = ?', [id]);
      return result.affectedRows > 0;
    },

    async close() {
      await pool.end();
    }
  };
}

// In-memory implementation with the same interface, used by tests.
function memoryRepository() {
  const rows = new Map();
  let nextNo = 1;
  const now = () => new Date().toISOString();
  return {
    async init() {},
    async ping() {},
    async get(id) {
      return rows.has(id) ? { ...rows.get(id) } : null;
    },
    async list({ status } = {}) {
      return [...rows.values()]
        .filter(row => !status || row.status === status)
        .reverse()
        .slice(0, 200)
        .map(row => ({ ...row }));
    },
    async create(fields) {
      const t = now();
      const row = { ticketId: randomUUID(), ticketNo: nextNo++, ...fields, createdAt: t, updatedAt: t };
      rows.set(row.ticketId, row);
      return { ...row };
    },
    async update(id, fields) {
      if (!rows.has(id)) return null;
      const row = { ...rows.get(id), ...fields, updatedAt: now() };
      rows.set(id, row);
      return { ...row };
    },
    async remove(id) {
      return rows.delete(id);
    },
    async close() {}
  };
}

module.exports = { SCHEMA, mysqlRepository, memoryRepository };
