const PRIORITIES = ['low', 'medium', 'high'];
const STATUSES = ['open', 'in_progress', 'closed'];
const TITLE_MAX = 255;

function checkTitle(title, required) {
  if (title === undefined) return required ? 'title is required' : null;
  if (typeof title !== 'string' || title.trim() === '') return 'title must be a non-empty string';
  if (title.trim().length > TITLE_MAX) return `title must be at most ${TITLE_MAX} characters`;
  return null;
}

function checkDescription(description) {
  if (description === undefined || description === null) return null;
  return typeof description === 'string' ? null : 'description must be a string or null';
}

function checkEnum(name, value, allowed) {
  if (value === undefined) return null;
  return allowed.includes(value) ? null : `${name} must be one of: ${allowed.join(', ')}`;
}

// Returns { error } or { value } with normalized fields for an INSERT.
// Status is always 'open' on create; a client-supplied status is ignored.
function validateCreate(body) {
  const { title, description, priority } = body || {};
  const error =
    checkTitle(title, true) ||
    checkDescription(description) ||
    checkEnum('priority', priority, PRIORITIES);
  if (error) return { error };
  return {
    value: {
      title: title.trim(),
      description: description ?? null,
      priority: priority ?? 'medium',
      status: 'open'
    }
  };
}

// Returns { error } or { value } containing only the fields being changed.
function validateUpdate(body) {
  const { title, description, priority, status } = body || {};
  const error =
    checkTitle(title, false) ||
    checkDescription(description) ||
    checkEnum('priority', priority, PRIORITIES) ||
    checkEnum('status', status, STATUSES);
  if (error) return { error };

  const value = {};
  if (title !== undefined) value.title = title.trim();
  if (description !== undefined) value.description = description;
  if (priority !== undefined) value.priority = priority;
  if (status !== undefined) value.status = status;
  if (Object.keys(value).length === 0) {
    return { error: 'provide at least one of: title, description, priority, status' };
  }
  return { value };
}

// Returns { error } or { value } with the optional status filter for GET /tickets.
function validateListQuery(query) {
  const { status } = query || {};
  const error = checkEnum('status', status, STATUSES);
  return error ? { error } : { value: { status } };
}

module.exports = { PRIORITIES, STATUSES, validateCreate, validateUpdate, validateListQuery };
