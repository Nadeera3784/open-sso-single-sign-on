'use strict'

const reqToken = {
  type: 'object',
  properties: {
    'access-key': { type: 'string' }
  },
  required: ['access-key']
}

const users = {
  headers: {
    type: 'object',
    properties: {
      'access-token': { type: 'string' }
    },
    required: ['access-token']
  },
  body: {
    type: 'object',
    properties: {
      username: { type: 'string' },
      email: { type: 'string' },
      fullname: { type: 'string' }
    },
    required: ['username', 'email']
  }
}

const accessToken = {
  querystring: {
    type: 'object',
    properties: {
      code: { type: 'string' }
    },
    required: ['code']
  }
}

const twitterOauthExchange = {
  body: {
    type: 'object',
    properties: {
      oauth_token: { type: 'string' },
      oauth_secret: { type: 'string' },
      oauth_verifier: { type: 'string' }
    },
    required: ['oauth_token', 'oauth_secret', 'oauth_verifier']
  }
}

module.exports = {
  reqToken,
  users,
  accessToken,
  twitterOauthExchange
}
