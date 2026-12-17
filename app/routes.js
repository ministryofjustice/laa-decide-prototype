//
// For guidance on how to create routes see:
// https://prototype-kit.service.gov.uk/docs/create-routes
//
const express = require('express');
const govukPrototypeKit = require('govuk-prototype-kit')
const router = govukPrototypeKit.requests.setupRouter()

// Route old landing-page bookmarks to the canonical versions page.
router.get([
  '/static',
  '/static/index',
  '/v6',
  '/v6/index',
  '/v6-v2',
  '/v6-v2/index',
  '/v6-v3',
  '/v6-v3/index',
  '/v6-v4',
  '/v6-v4/index',
  '/v6-v5', '/v6-v5/index',
  '/v6-v6', '/v6-v6/index'
], function(req, res) {
  res.redirect('/');
});

router.get('/', function(req, res) {
  res.render('v6-v5/index.njk', { pageTitle: 'Civil Decide prototype' });
});

// Add your routes here
const static = require('./routes/static.js');
const latest = require('./routes/latest.js');
const v2 = require('./routes/v2.js');
const v3 = require('./routes/v3.js');
const v4 = require('./routes/v4.js');
const v5 = require('./routes/v5.js');
const v6 = require('./routes/v6.js');
const v6v2 = require('./routes/v6-v2.js');
const v6v3 = require('./routes/v6-v3.js');
const v6v4 = require('./routes/v6-v4.js');
const createV6v5Router = require('./routes/v6-v5.js');
const v6v5 = createV6v5Router();
const v6v6 = require('./routes/v6-v6.js');
const stakeholderProceedings = createV6v5Router({
  versionKey: 'consolidated-proceedings-v6',
  basePath: '/v6/proceedings'
});

// Call in routes file from routes folder to keep routes.js cleaner
router.use('/v2', v2);
router.use('/v3', v3);
router.use('/v4', v4);
router.use('/v5', v5);
router.use('/v6/proceedings', function(req, res, next) {
  if (req.session.data['consolidated-v6'] !== true) return res.status(404).send('Page not found');
  next();
}, stakeholderProceedings);
router.use('/v6', v6);
router.use('/v6-v2', v6v2);
router.use('/v6-v3', v6v3);
router.use('/v6-v4', v6v4);
router.use('/v6-v5', v6v5);
router.use('/v6-v6', v6v6);
router.use('/latest', latest);
router.use('/static', static);

router.use('/assets', express.static('node_modules/govuk-frontend/dist/govuk/assets'));
router.use('/node_modules', express.static('node_modules'));
