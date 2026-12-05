const express = require('express');
const { validateCreate, validateUpdate, validateListQuery } = require('../validation');

const NOT_FOUND = { error: 'ticket not found' };

// Forward rejected promises to the error middleware (Express 4 does not).
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

function ticketsRouter(repo) {
  const router = express.Router();

  router.get('/', wrap(async (req, res) => {
    const { error, value } = validateListQuery(req.query);
    if (error) return res.status(400).json({ error });
    res.json(await repo.list(value));
  }));

  router.post('/', wrap(async (req, res) => {
    const { error, value } = validateCreate(req.body);
    if (error) return res.status(400).json({ error });
    res.status(201).json(await repo.create(value));
  }));

  router.get('/:id', wrap(async (req, res) => {
    const ticket = await repo.get(req.params.id);
    if (!ticket) return res.status(404).json(NOT_FOUND);
    res.json(ticket);
  }));

  router.put('/:id', wrap(async (req, res) => {
    const { error, value } = validateUpdate(req.body);
    if (error) return res.status(400).json({ error });
    const ticket = await repo.update(req.params.id, value);
    if (!ticket) return res.status(404).json(NOT_FOUND);
    res.json(ticket);
  }));

  router.delete('/:id', wrap(async (req, res) => {
    if (!(await repo.remove(req.params.id))) return res.status(404).json(NOT_FOUND);
    res.status(204).send();
  }));

  return router;
}

module.exports = { ticketsRouter };
