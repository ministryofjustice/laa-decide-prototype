const { createHash, timingSafeEqual } = require('node:crypto')
const govukPrototypeKit = require('govuk-prototype-kit')
const createRouter = require('./v6-v5')
const { documents, reference, findReview } = require('../services/v6-prior-authority-review')
const router = govukPrototypeKit.requests.setupRouter()

function passwordDigest(password) {
  return createHash('sha256').update(password).digest()
}

router.use(function(req, res, next) {
  res.set('Cache-Control', 'no-store')
  next()
})

router.get('/sign-out', function(req, res) {
  delete req.session.version6Access
  res.clearCookie('authentication', { path: '/' })
  res.redirect('/manage-prototype/password?returnURL=%2F')
})

router.use(function(req, res, next) {
  if (!process.env.VERSION_6_PASSWORD) {
    return res.status(503).render('v6-v6/password.njk', { configurationError: true })
  }
  next()
})

router.get('/password', function(req, res) {
  if (req.session.version6Access === passwordDigest(process.env.VERSION_6_PASSWORD).toString('hex')) {
    return res.redirect('/v6-v6/open-applications')
  }
  res.render('v6-v6/password.njk')
})

router.post('/password', function(req, res, next) {
  const password = req.body._version6Password
  const expected = passwordDigest(process.env.VERSION_6_PASSWORD)
  if (typeof password !== 'string' || !timingSafeEqual(passwordDigest(password), expected)) {
    return res.status(400).render('v6-v6/password.njk', {
      errorMessage: password ? 'The password is not correct' : 'Enter the Version 6 password'
    })
  }
  req.session.version6Access = expected.toString('hex')
  req.session.save(function(error) {
    if (error) return next(error)
    res.redirect('/v6-v6/open-applications')
  })
})

router.use(function(req, res, next) {
  if (req.session.version6Access === passwordDigest(process.env.VERSION_6_PASSWORD).toString('hex')) {
    return next()
  }
  res.redirect('/v6-v6/password')
})

router.get('/application/PA-REVIEW-001', function(req, res) {
  res.redirect('/v6-v6/application/' + reference + '#prior-authority')
})

router.get('/review-evidence/:document', function(req, res) {
  if (!Object.hasOwn(documents, req.params.document)) {
    return res.status(404).send('Review document not found')
  }
  const requestedReference = req.query.reference || reference
  if (requestedReference !== reference && !findReview(req.session.data['v6-v6'] || {}, requestedReference)) {
    return res.status(404).send('Review application not found')
  }
  res.render('v6-v6/review-evidence.njk', {
    document: documents[req.params.document],
    reference: requestedReference
  })
})

router.use(createRouter({
  versionKey: 'v6-v6',
  basePath: '/v6-v6',
  includePriorAuthorityReview: true
}))

module.exports = router
