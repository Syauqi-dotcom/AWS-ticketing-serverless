// One JSON object per line: CloudWatch Logs Insights can filter on fields directly,
// e.g. `fields @timestamp, msg, status | filter level = "error"`.
function log(level, msg, extra = {}) {
  if (process.env.LOG_SILENT === '1') return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...extra });
  (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
}

module.exports = {
  info: (msg, extra) => log('info', msg, extra),
  warn: (msg, extra) => log('warn', msg, extra),
  error: (msg, extra) => log('error', msg, extra)
};
