const express = require('express');
const db = require('./db');
const requireLogin = require('./require-login');

const router = express.Router();

router.get('/invoices/:id', requireLogin, async (req, res) => {
  const rows = await db.query('SELECT * FROM invoices WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.sendStatus(404);
  res.json(rows[0]);
});

module.exports = router;
