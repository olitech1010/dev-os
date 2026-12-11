const express = require('express');
const db = require('./db');

const router = express.Router();

router.get('/products', async (req, res) => {
  const term = req.query.q || '';
  const rows = await db.query(`SELECT id, name FROM products WHERE name ILIKE '%${term}%'`);
  res.json(rows);
});

module.exports = router;
