const govukPrototypeKit = require('govuk-prototype-kit')
const createRouter = require('./v6-v5')
const { documents, reference, findReview } = require('../services/v6-prior-authority-review')
const router = govukPrototypeKit.requests.setupRouter()

router.use(function(req, res, next) {
  res.set('Cache-Control', 'no-store')
  next()
})

router.get('/sign-out', function(req, res) {
  delete req.session.version6Access
  res.clearCookie('authentication', { path: '/' })
  res.redirect('/manage-prototype/password?returnURL=%2F')
})

router.get('/password', function(req, res) {
  res.redirect('/v6-v6/open-applications')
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
