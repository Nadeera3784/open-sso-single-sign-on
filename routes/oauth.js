'use strict'
const moment = require('moment')
const { v4: uuidv4 } = require('uuid')
const obase64 = require('../lib/obase64')
const schema = require('../schemas/oauth')
const { User } = require('../models/user')
const { DataSSO } = require('../models/data_sso')
const { LastLogin } = require('../models/last_login')
const { LogWebhook } = require('../models/log_webhook')
const config = require('../config.js')
const helper = require('../lib/helper')
const otp = require('../lib/otp')
const axios = require('axios')
const OAuth = require('oauth-1.0a')
const crypto = require('crypto')

/**
 * Setup Twitter Oauth-1.0a Signature
 */
const oauth = OAuth({
  consumer: {
    key: config.oauth.x.consumer_api_key,
    secret: config.oauth.x.consumer_api_secret
  },
  signature_method: 'HMAC-SHA1',
  hash_function (baseString, key) {
    return crypto.createHmac('sha1', key).update(baseString).digest('base64')
  }
})

async function _verifyKey (xKey) {
  const result = await DataSSO.findAll({
    where: {
      key: xKey,
      status: 1
    }
  })
  if (result && result.length > 0) {
    return true
  }
  return false
}

async function _getDataKey (xKey, server) {
  let cached = await server.cacheman.get('oauth_token_data_' + xKey)
  if (cached === null || cached === undefined) {
    const result = await DataSSO.findAll({
      where: {
        key: xKey,
        status: 1
      }
    })
    await server.cacheman.set('oauth_token_data_' + xKey, result, config.cache.ttl.master_data)
    // refresh cached data
    cached = await server.cacheman.get('oauth_token_data_' + xKey)
  }
  if (cached) {
    if (cached && cached.length > 0) {
      return cached
    }
  }
  return []
}

function getRequestOrigin (request) {
  const origin = request.headers.origin
  const referer = request.headers.referer
  return origin || referer
}

async function _sendWebhook (eventType, objData, ssoKey, server) {
  if (ssoKey !== '') {
    const sso = await _getDataKey(ssoKey, server)
    if (sso && sso.length > 0) {
      if (sso[0].webhook_url && sso[0].webhook_url !== '') {
        const objDataRequest = {
          event_id: uuidv4(),
          event_key: ssoKey,
          event_type: eventType,
          event_name: sso[0].name,
          event_owner: sso[0].username,
          event_data: objData
        }

        const objDataToSave = { ...objDataRequest }
        const timeNow = moment().valueOf()
        objDataToSave.event_data = JSON.stringify(objDataRequest.event_data)
        objDataToSave.created_at = timeNow
        objDataToSave.created_at_month = moment(timeNow).format('MMMM')
        objDataToSave.created_at_year = parseInt(moment(timeNow).format('YYYY'))
        objDataToSave.endpoint = sso[0].webhook_url

        try {
          const response = await axios.post(sso[0].webhook_url, objDataRequest, {
            headers: {
              'Content-Type': 'application/json',
              'X-Signature': helper.generateSignature(ssoKey, JSON.stringify(objDataRequest))
            },
            timeout: 30000
          })
          objDataToSave.http_status = response.status
          objDataToSave.http_response = JSON.stringify(response.data)
          LogWebhook.create(objDataToSave).catch(err => {
            console.log(err)
          })
        } catch (error) {
          if (error.response) {
            objDataToSave.http_status = error.response.status
            objDataToSave.http_response = JSON.stringify(error.response.data)
            LogWebhook.create(objDataToSave).catch(err => {
              console.log(err)
            })
          } else if (error.code === 'ECONNABORTED') {
            objDataToSave.http_status = 408
            objDataToSave.http_response = JSON.stringify('Request timeout')
            LogWebhook.create(objDataToSave).catch(err => {
              console.log(err)
            })
          } else {
            objDataToSave.http_status = 500
            objDataToSave.http_response = JSON.stringify(error.message)
            LogWebhook.create(objDataToSave).catch(err => {
              console.log(err)
            })
          }
        }
      }
    }
  }
}

async function apiRoute (server, options) {
  server.post('/api/github/oauth/access_token', { schema: schema.accessToken }, async (request, reply) => {
    const { code } = request.query
    try {
      const tokenResponse = await axios.post('https://github.com/login/oauth/access_token', {
        client_id: config.oauth.github.client_id,
        client_secret: config.oauth.github.client_secret,
        code
      }, {
        headers: { Accept: 'application/json' }
      })

      const accessToken = tokenResponse.data.access_token

      const userResponse = await axios.get('https://api.github.com/user', {
        headers: { Authorization: `Bearer ${accessToken}` }
      })

      const user = userResponse.data

      // Fetch email info
      const emailResponse = await axios.get('https://api.github.com/user/emails', {
        headers: { Authorization: `Bearer ${accessToken}` }
      })

      const emails = emailResponse.data
      const primaryEmail = emails.find(email => email.primary).email

      // Add primary email to user object
      user.email = primaryEmail

      reply.ok('Get user data successfully!', { success: true, data: user })
    } catch (error) {
      reply.error('Failed to authenticate with GitHub')
    }
    await reply
  })

  server.post('/api/gitlab/oauth/access_token', { schema: schema.accessToken }, async (request, reply) => {
    const { code, key, url } = request.query
    try {
      const response = await axios.post('https://gitlab.com/oauth/token', new URLSearchParams({
        client_id: config.oauth.gitlab.client_id,
        client_secret: config.oauth.gitlab.client_secret,
        code,
        grant_type: 'authorization_code'
      }).toString() + '&redirect_uri=' + encodeURIComponent(url + '?key=' + key + '&source=gitlab'), {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        }
      })

      // Use the access token to fetch user information
      const userResponse = await axios.get('https://gitlab.com/api/v4/user', {
        headers: {
          Authorization: `Bearer ${response.data.access_token}`
        }
      })

      const user = userResponse.data

      reply.ok('Get user data successfully!', { success: true, data: user })
    } catch (error) {
      console.error('Error response:', error.response ? error.response.data : error.message)
      reply.error('Failed to authenticate with GitLab')
    }
    await reply
  })

  server.post('/api/entra/oauth/access_token', { schema: schema.accessToken }, async (request, reply) => {
    const { code } = request.query

    if (!code) {
      return reply.error('Authorization code is required')
    }

    try {
      const tokenResponse = await axios.post(
        `https://login.microsoftonline.com/${config.oauth.entra.tenantId}/oauth2/v2.0/token`,
        new URLSearchParams({
          client_id: config.oauth.entra.clientId,
          scope: 'openid profile email User.Read offline_access',
          code,
          redirect_uri: config.oauth.entra.redirectUri,
          grant_type: 'authorization_code',
          client_secret: config.oauth.entra.clientSecret
        }).toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }
      )

      const accessToken = tokenResponse.data.access_token
      const refreshToken = tokenResponse.data.refresh_token

      // Store the refresh token securely for later use
      let storedRefreshToken = refreshToken

      const parseUserPrincipalName = (userPrincipalName) => {
        // Check if the userPrincipalName contains '#EXT#', which indicates an external user
        const extIndex = userPrincipalName.indexOf('#EXT#')
        if (extIndex !== -1) {
          // Extract the original email address
          const originalEmail = userPrincipalName.substring(0, extIndex).replace('_', '@')
          return originalEmail
        } else {
          // If it's not an external user, return the userPrincipalName as it is
          return userPrincipalName
        }
      }

      const getUserData = async (token) => {
        const userResponse = await axios.get('https://graph.microsoft.com/v1.0/me', {
          headers: { Authorization: `Bearer ${token}` }
        })

        userResponse.data.userPrincipalNameParsed = parseUserPrincipalName(userResponse.data.userPrincipalName)

        return userResponse.data
      }

      let user = null

      try {
        user = await getUserData(accessToken)
      } catch (error) {
        if ((error.response && error.response.status === 401) || (error.response && error.response.status === 400)) {
          const refreshResponse = await axios.post(
            `https://login.microsoftonline.com/${config.oauth.entra.tenantId}/oauth2/v2.0/token`,
            new URLSearchParams({
              client_id: config.oauth.entra.clientId,
              scope: 'openid profile email User.Read offline_access',
              refresh_token: storedRefreshToken,
              redirect_uri: config.oauth.entra.redirectUri,
              grant_type: 'refresh_token',
              client_secret: config.oauth.entra.clientSecret
            }).toString(),
            {
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
            }
          )

          user = await getUserData(refreshResponse.data.access_token)
          storedRefreshToken = refreshResponse.data.refresh_token
        } else {
          throw error
        }
      }

      reply.ok('Get user data successfully!', { success: true, data: user })
    } catch (error) {
      console.log(error.response.status, error.response.data.error)
      console.error('Error response:', error.response ? error.response.data : error.message)
      let errMessage = ''
      if (error.response.data.error === 'invalid_grant') {
        errMessage = 'Invalid grant, your session already expired. Please try again.'
      } else {
        errMessage = 'Failed to authenticate with Microsoft Entra ID'
      }
      reply.ok(errMessage, { success: false })
    }
    await reply
  })

  /**
   * Access Token v2
   * This Twitter API is using Oauth 2.
   * We can't using this for today because there is no access to getting user email information.
   * But we keep this API service for future update.
   */
  server.post('/api/x/oauth/access_token/v2', { schema: schema.accessToken }, async (request, reply) => {
    const { code, url } = request.query
    try {
      const response = await axios.post('https://api.twitter.com/2/oauth2/token', new URLSearchParams({
        code,
        grant_type: 'authorization_code',
        redirect_uri: url,
        client_id: config.oauth.x.client_id,
        client_secret: config.oauth.x.client_secret,
        code_verifier: 'challenge'
      }).toString(), {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: 'Basic ' + Buffer.from(`${config.oauth.x.client_id}:${config.oauth.x.client_secret}`).toString('base64')
        }
      })

      // Get user info from Twitter
      const v2UserInfo = await axios.get('https://api.x.com/2/users/me', {
        headers: { Authorization: `Bearer ${response.data.access_token}` },
        params: {
          'user.fields': 'profile_image_url'
        }
      })

      const user = v2UserInfo.data

      reply.ok('Get user data successfully!', { success: true, data: user })
    } catch (error) {
      console.error('Error response:', error.response ? error.response.data : error.message)
      reply.error('Failed to authenticate with X')
    }
    await reply
  })

  /**
   * Request Token
   * Twitter API Oauth 1.1
   */
  server.post('/api/x/oauth/request_token', async (request, reply) => {
    try {
      const requestTokenResponse = await axios.post('https://api.twitter.com/oauth/request_token', null, {
        headers: oauth.toHeader(oauth.authorize({
          url: 'https://api.twitter.com/oauth/request_token',
          method: 'POST'
        }))
      })

      const requestTokenParams = new URLSearchParams(requestTokenResponse.data)
      const oauthToken = requestTokenParams.get('oauth_token')
      const oauthTokenSecret = requestTokenParams.get('oauth_token_secret')
      return reply.ok('Successful to generate request token!', {
        success: true,
        data: {
          oauth_token: oauthToken,
          oauth_secret: oauthTokenSecret
        }
      })
    } catch (err) {
      return reply.ok('Failed to generate request token!', { success: false })
    }
  })

  /**
   * Exchange Token
   * Twitter API Oauth 1.1
   */
  server.post('/api/x/oauth/exchange_token', { schema: schema.twitterOauthExchange }, async (request, reply) => {
    try {
      const oauthToken = request.body.oauth_token
      const oauthSecret = request.body.oauth_secret
      const oauthVerifier = request.body.oauth_verifier

      const authHeader = oauth.toHeader(oauth.authorize({
        url: 'https://api.twitter.com/oauth/access_token',
        method: 'POST'
      }, {
        key: oauthToken,
        secret: oauthSecret
      }))

      const accessTokenResponse = await axios.post(
        'https://api.twitter.com/oauth/access_token',
        `oauth_verifier=${oauthVerifier}`,
        {
          headers: {
            Authorization: authHeader.Authorization,
            'Content-Type': 'application/x-www-form-urlencoded'
          }
        }
      )

      const accessTokenParams = new URLSearchParams(accessTokenResponse.data)
      const accessToken = accessTokenParams.get('oauth_token')
      const accessTokenSecret = accessTokenParams.get('oauth_token_secret')

      // Use OAuth 1.0a to fetch user info
      const userAuthHeader = oauth.toHeader(oauth.authorize({
        url: 'https://api.twitter.com/1.1/account/verify_credentials.json?include_email=true&skip_status=true',
        method: 'GET'
      }, {
        key: accessToken,
        secret: accessTokenSecret
      }))

      const userResponse = await axios.get('https://api.twitter.com/1.1/account/verify_credentials.json?include_email=true&skip_status=true', {
        headers: {
          Authorization: userAuthHeader.Authorization
        }
      })

      const user = userResponse.data
      return reply.ok('Successful to get data user!', {
        success: true,
        data: user
      })
    } catch (error) {
      console.error('Error response:', error.response ? error.response.data : error.message)
      return reply.ok('Failed to get data user!', { success: false })
    }
  })

  server.get('/api/oauth/request_token', {
    schema: { headers: schema.reqToken }
  }, async (request, reply) => {
    if (request.headers['access-key'] === '') {
      return reply.badRequest('Access key is required!', { success: false })
    }

    const xKey = request.headers['access-key']

    // Check the access key is valid
    if (xKey === config.oauth.access_key) { // special access
      const reqToken = obase64.encode(xKey, 5)
      reply.ok('Access token successfully generated!', { success: true, access_token: reqToken })
    } else { // normal access
      // check mode strict
      const sso = await _getDataKey(xKey, server)
      if (sso && sso.length > 0) {
        if (sso[0].mode_strict) {
          const origin = helper.extractOrigin(getRequestOrigin(request))
          const baseOrigin = helper.extractOrigin(config.baseUrl)
          // skip if same domain
          if (origin !== baseOrigin) {
            if (!helper.isWhitelisted(origin, JSON.parse(sso[0].whitelist))) {
              if (helper.getConfig('trustProxy', false)) {
                const clientIp = request.ips.length > 0 ? request.ips[0] : request.ip
                if (!helper.isLocalIp(clientIp)) {
                  return reply.badRequest('Your request is not allowed!', { success: false })
                }
              } else {
                return reply.badRequest('Your request is not allowed!', { success: false })
              }
            }
          }
        }
      } else {
        return reply.badRequest('Wrong access key!', { success: false })
      }

      let cached = await server.cacheman.get('oauth_token_' + xKey)
      if (cached === null || cached === undefined) {
        const verified = await _verifyKey(xKey)
        await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
        // refresh cached data
        cached = await server.cacheman.get('oauth_token_' + xKey)
      }
      if (cached) {
        const reqToken = obase64.encode(xKey, 5)
        return reply.ok('Access token successfully generated!', { success: true, access_token: reqToken })
      }
      return reply.ok('Failed to generate access token!', { success: false })
    }

    await reply
  })

  server.post('/api/oauth/google', { schema: schema.users }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return await reply.badRequest('Access token is required!', { success: false })
    }
    if (!config.oauth.google.enable) {
      return await reply.badRequest('Oauth google is disabled!', { success: false })
    }
    let isValid = false
    const xToken = request.headers['access-token']
    let xKey = ''

    try {
      xKey = obase64.decode(xToken)
      if (xKey === config.oauth.access_key) {
        isValid = true
      } else {
        let cached = await server.cacheman.get('oauth_token_' + xKey)
        if (cached === null || cached === undefined) {
          const verified = await _verifyKey(xKey)
          await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
          // refresh cached data
          cached = await server.cacheman.get('oauth_token_' + xKey)
        }
        isValid = cached
      }
    } catch (err) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    let etoken = ''

    const result = await User.findAll({
      where: { username: request.body.username }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result) {
      if (result.length > 0) {
        // if user found
        if (result[0].method === 'oauth' && result[0].service === 'google') {
          if (result[0].status) {
            // check otp
            const otpErrHeader = []
            const otpHeader = []
            const otpStatus = []

            if (helper.getConfig('totp.email.enable', false)) {
              if (result[0].email_2fa) {
                otpHeader.push('email')
                // generate otp
                const totpEmail = otp.generate(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                const totpSeconds = otp.getRemainingSeconds(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                // check header
                if (request.headers['x-email-otp']) {
                  if (request.headers['x-email-otp'] === totpEmail) {
                    // valid
                    otpStatus.push('email')
                  }
                } else {
                  otpErrHeader.push('x-email-otp')
                  // sending otp via email
                  const htmlEmailOTP = await server.view('email-otp', {
                    mail_subject: 'Verify your identity at ' + config.siteName,
                    mail_otp_code: totpEmail,
                    mail_otp_seconds: totpSeconds,
                    mail_sitename: config.siteName,
                    mail_baseurl: config.baseUrl,
                    mail_img_logo: config.logoEmail
                  })

                  await server.nodemailer.sendMail({
                    from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
                    to: result[0].email,
                    subject: 'Verify Your Identity at ' + config.siteName,
                    html: htmlEmailOTP
                  })
                }
              }
            }

            if (helper.getConfig('totp.authenticator.enable', false)) {
              if (result[0].ga_2fa) {
                otpHeader.push('ga')
                // generate otp
                const totpGA = otp.generate(result[0].username, result[0].ga_2fa_secret, 30)
                // check header
                if (request.headers['x-ga-otp']) {
                  if (request.headers['x-ga-otp'] === totpGA) {
                    // valid
                    otpStatus.push('ga')
                  }
                } else {
                  otpErrHeader.push('x-ga-otp')
                }
              }
            }

            if (otpErrHeader.length > 0) {
              return await reply.badRequest('OTP Required!', {
                required: otpErrHeader
              })
            } else {
              if (otpHeader.length !== otpStatus.length) {
                return await reply.unauthorized('OTP Code Expires!')
              }
            }

            // if valid then continue below
            etoken = server.jwt.sign({
              uid: result[0].id,
              unm: result[0].username,
              name: result[0].fullname,
              mail: result[0].email,
              role: result[0].role,
              gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(result[0].email)),
              hash: obase64.encode(result[0].role)
            })

            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // if user found, update value gravatar
              if (request.body.gravatar !== result[0].gravatar) {
                await User.update({
                  gravatar: decoded.gravatar
                }, {
                  where: {
                    id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }

              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create new value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_google', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth google success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Your account is suspended!', { success: false })
          }
        } else {
          reply.ok('Oauth google failed! Your account already registered via different service!', { success: false })
        }
      } else {
        // if user not found, register it
        const timeNow = moment().valueOf()

        const body = {
          id: uuidv4(),
          gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(request.body.email)),
          username: request.body.username,
          fullname: request.body.fullname,
          email: request.body.email,
          hash: '',
          status: 1,
          method: 'oauth',
          service: 'google',
          created_at: timeNow,
          modified_at: timeNow,
          created_at_month: moment(timeNow).format('MMMM'),
          created_at_year: parseInt(moment(timeNow).format('YYYY'))
        }

        const result = await User.count()

        if (result <= 0) {
          body.role = 'admin'
        } else {
          body.role = 'member'
        }

        // check email
        const isExist = await User.findAll({
          where: { email: request.body.email }
        })

        if (isExist && isExist.length === 0) {
          // standard user registration
          const result = User.create(body).catch(err => {
            return reply.sequelizeError(err)
          })
          if (result) {
            etoken = server.jwt.sign({
              uid: body.id,
              unm: body.username,
              name: body.fullname,
              mail: body.email,
              role: body.role,
              gravatar: body.gravatar,
              hash: obase64.encode(body.role)
            })
            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found in last_logins, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found in last_logins, create value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_google', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth google success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Failed to oauth google!', { success: false })
          }
        } else {
          reply.ok('Oauth google failed! Email address already registered via different service!', { success: false })
        }
      }
    } else {
      reply.ok('Failed to Oauth google!', { success: false })
    }

    await reply
  })

  server.post('/api/oauth/apple', { schema: schema.users }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return await reply.badRequest('Access token is required!', { success: false })
    }
    if (!config.oauth.apple.enable) {
      return await reply.badRequest('Oauth apple is disabled!', { success: false })
    }
    let isValid = false
    const xToken = request.headers['access-token']
    let xKey = ''

    try {
      xKey = obase64.decode(xToken)
      if (xKey === config.oauth.access_key) {
        isValid = true
      } else {
        let cached = await server.cacheman.get('oauth_token_' + xKey)
        if (cached === null || cached === undefined) {
          const verified = await _verifyKey(xKey)
          await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
          // refresh cached data
          cached = await server.cacheman.get('oauth_token_' + xKey)
        }
        isValid = cached
      }
    } catch (err) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    let etoken = ''

    const result = await User.findAll({
      where: { username: request.body.username }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result) {
      if (result.length > 0) {
        // if user found
        if (result[0].method === 'oauth' && result[0].service === 'apple') {
          if (result[0].status) {
            // check otp
            const otpErrHeader = []
            const otpHeader = []
            const otpStatus = []
            if (helper.getConfig('totp.email.enable', false)) {
              if (result[0].email_2fa) {
                otpHeader.push('email')
                // generate otp
                const totpEmail = otp.generate(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                const totpSeconds = otp.getRemainingSeconds(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                // check header
                if (request.headers['x-email-otp']) {
                  if (request.headers['x-email-otp'] === totpEmail) {
                    // valid
                    otpStatus.push('email')
                  }
                } else {
                  otpErrHeader.push('x-email-otp')
                  // sending otp via email
                  const htmlEmailOTP = await server.view('email-otp', {
                    mail_subject: 'Verify your identity at ' + config.siteName,
                    mail_otp_code: totpEmail,
                    mail_otp_seconds: totpSeconds,
                    mail_sitename: config.siteName,
                    mail_baseurl: config.baseUrl,
                    mail_img_logo: config.logoEmail
                  })

                  await server.nodemailer.sendMail({
                    from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
                    to: result[0].email,
                    subject: 'Verify Your Identity at ' + config.siteName,
                    html: htmlEmailOTP
                  })
                }
              }
            }

            if (helper.getConfig('totp.authenticator.enable', false)) {
              if (result[0].ga_2fa) {
                otpHeader.push('ga')
                // generate otp
                const totpGA = otp.generate(result[0].username, result[0].ga_2fa_secret, 30)
                // check header
                if (request.headers['x-ga-otp']) {
                  if (request.headers['x-ga-otp'] === totpGA) {
                    // valid
                    otpStatus.push('ga')
                  }
                } else {
                  otpErrHeader.push('x-ga-otp')
                }
              }
            }

            if (otpErrHeader.length > 0) {
              return await reply.badRequest('OTP Required!', {
                required: otpErrHeader
              })
            } else {
              if (otpHeader.length !== otpStatus.length) {
                return await reply.unauthorized('OTP Code Expires!')
              }
            }

            // if valid then continue below
            etoken = server.jwt.sign({
              uid: result[0].id,
              unm: result[0].username,
              name: result[0].fullname,
              mail: result[0].email,
              role: result[0].role,
              gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(result[0].email)),
              hash: obase64.encode(result[0].role)
            })

            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // if user found, update value gravatar
              if (request.body.gravatar !== result[0].gravatar) {
                await User.update({
                  gravatar: decoded.gravatar
                }, {
                  where: {
                    id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }

              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create new value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_apple', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth apple success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Your account is suspended!', { success: false })
          }
        } else {
          reply.ok('Oauth apple failed! Your account already registered via different service!', { success: false })
        }
      } else {
        // if user not found, register it
        const timeNow = moment().valueOf()

        const body = {
          id: uuidv4(),
          gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(request.body.email)),
          username: request.body.username,
          fullname: request.body.fullname,
          email: request.body.email,
          hash: '',
          status: 1,
          method: 'oauth',
          service: 'apple',
          created_at: timeNow,
          modified_at: timeNow,
          created_at_month: moment(timeNow).format('MMMM'),
          created_at_year: parseInt(moment(timeNow).format('YYYY'))
        }

        const result = await User.count()

        if (result <= 0) {
          body.role = 'admin'
        } else {
          body.role = 'member'
        }

        // check email
        const isExist = await User.findAll({
          where: { email: request.body.email }
        })

        if (isExist && isExist.length === 0) {
          // standard user registration
          const result = User.create(body).catch(err => {
            return reply.sequelizeError(err)
          })
          if (result) {
            etoken = server.jwt.sign({
              uid: body.id,
              unm: body.username,
              name: body.fullname,
              mail: body.email,
              role: body.role,
              gravatar: body.gravatar,
              hash: obase64.encode(body.role)
            })
            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_apple', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth apple success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Failed to oauth apple!', { success: false })
          }
        } else {
          reply.ok('Oauth apple failed! Email address already registered via different service!', { success: false })
        }
      }
    } else {
      reply.ok('Failed to Oauth apple!', { success: false })
    }

    await reply
  })

  server.post('/api/oauth/github', { schema: schema.users }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return await reply.badRequest('Access token is required!', { success: false })
    }
    if (!config.oauth.github.enable) {
      return await reply.badRequest('Oauth github is disabled!', { success: false })
    }
    let isValid = false
    const xToken = request.headers['access-token']
    let xKey = ''

    try {
      xKey = obase64.decode(xToken)
      if (xKey === config.oauth.access_key) {
        isValid = true
      } else {
        let cached = await server.cacheman.get('oauth_token_' + xKey)
        if (cached === null || cached === undefined) {
          const verified = await _verifyKey(xKey)
          await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
          // refresh cached data
          cached = await server.cacheman.get('oauth_token_' + xKey)
        }
        isValid = cached
      }
    } catch (err) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    let etoken = ''

    const result = await User.findAll({
      where: { username: request.body.username }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result) {
      if (result.length > 0) {
        // if user found
        if (result[0].method === 'oauth' && result[0].service === 'github') {
          if (result[0].status) {
            // check otp
            const otpErrHeader = []
            const otpHeader = []
            const otpStatus = []

            if (helper.getConfig('totp.email.enable', false)) {
              if (result[0].email_2fa) {
                otpHeader.push('email')
                // generate otp
                const totpEmail = otp.generate(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                const totpSeconds = otp.getRemainingSeconds(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                // check header
                if (request.headers['x-email-otp']) {
                  if (request.headers['x-email-otp'] === totpEmail) {
                    // valid
                    otpStatus.push('email')
                  }
                } else {
                  otpErrHeader.push('x-email-otp')
                  // sending otp via email
                  const htmlEmailOTP = await server.view('email-otp', {
                    mail_subject: 'Verify your identity at ' + config.siteName,
                    mail_otp_code: totpEmail,
                    mail_otp_seconds: totpSeconds,
                    mail_sitename: config.siteName,
                    mail_baseurl: config.baseUrl,
                    mail_img_logo: config.logoEmail
                  })

                  await server.nodemailer.sendMail({
                    from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
                    to: result[0].email,
                    subject: 'Verify Your Identity at ' + config.siteName,
                    html: htmlEmailOTP
                  })
                }
              }
            }

            if (helper.getConfig('totp.authenticator.enable', false)) {
              if (result[0].ga_2fa) {
                otpHeader.push('ga')
                // generate otp
                const totpGA = otp.generate(result[0].username, result[0].ga_2fa_secret, 30)
                // check header
                if (request.headers['x-ga-otp']) {
                  if (request.headers['x-ga-otp'] === totpGA) {
                    // valid
                    otpStatus.push('ga')
                  }
                } else {
                  otpErrHeader.push('x-ga-otp')
                }
              }
            }

            if (otpErrHeader.length > 0) {
              return await reply.badRequest('OTP Required!', {
                required: otpErrHeader
              })
            } else {
              if (otpHeader.length !== otpStatus.length) {
                return await reply.unauthorized('OTP Code Expires!')
              }
            }

            // if valid then continue below
            etoken = server.jwt.sign({
              uid: result[0].id,
              unm: result[0].username,
              name: result[0].fullname,
              mail: result[0].email,
              role: result[0].role,
              gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(result[0].email)),
              hash: obase64.encode(result[0].role)
            })

            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // if user found, update value gravatar
              if (request.body.gravatar !== result[0].gravatar) {
                await User.update({
                  gravatar: decoded.gravatar
                }, {
                  where: {
                    id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }

              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create new value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_github', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth github success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Your account is suspended!', { success: false })
          }
        } else {
          reply.ok('Oauth github failed! Your account already registered via different service!', { success: false })
        }
      } else {
        // if user not found, register it
        const timeNow = moment().valueOf()

        const body = {
          id: uuidv4(),
          gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(request.body.email)),
          username: request.body.username,
          fullname: request.body.fullname,
          email: request.body.email,
          hash: '',
          status: 1,
          method: 'oauth',
          service: 'github',
          created_at: timeNow,
          modified_at: timeNow,
          created_at_month: moment(timeNow).format('MMMM'),
          created_at_year: parseInt(moment(timeNow).format('YYYY'))
        }

        const result = await User.count()

        if (result <= 0) {
          body.role = 'admin'
        } else {
          body.role = 'member'
        }

        // check email
        const isExist = await User.findAll({
          where: { email: request.body.email }
        })

        if (isExist && isExist.length === 0) {
          // standard user registration
          const result = User.create(body).catch(err => {
            return reply.sequelizeError(err)
          })
          if (result) {
            etoken = server.jwt.sign({
              uid: body.id,
              unm: body.username,
              name: body.fullname,
              mail: body.email,
              role: body.role,
              gravatar: body.gravatar,
              hash: obase64.encode(body.role)
            })
            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found in last_logins, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found in last_logins, create value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_github', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth github success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Failed to oauth github!', { success: false })
          }
        } else {
          reply.ok('Oauth github failed! Email address already registered via different service!', { success: false })
        }
      }
    } else {
      reply.ok('Failed to Oauth github!', { success: false })
    }

    await reply
  })

  server.post('/api/oauth/gitlab', { schema: schema.users }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return await reply.badRequest('Access token is required!', { success: false })
    }
    if (!config.oauth.gitlab.enable) {
      return await reply.badRequest('Oauth gitlab is disabled!', { success: false })
    }
    let isValid = false
    const xToken = request.headers['access-token']
    let xKey = ''

    try {
      xKey = obase64.decode(xToken)
      if (xKey === config.oauth.access_key) {
        isValid = true
      } else {
        let cached = await server.cacheman.get('oauth_token_' + xKey)
        if (cached === null || cached === undefined) {
          const verified = await _verifyKey(xKey)
          await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
          // refresh cached data
          cached = await server.cacheman.get('oauth_token_' + xKey)
        }
        isValid = cached
      }
    } catch (err) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    let etoken = ''

    const result = await User.findAll({
      where: { username: request.body.username }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result) {
      if (result.length > 0) {
        // if user found
        if (result[0].method === 'oauth' && result[0].service === 'gitlab') {
          if (result[0].status) {
            // check otp
            const otpErrHeader = []
            const otpHeader = []
            const otpStatus = []

            if (helper.getConfig('totp.email.enable', false)) {
              if (result[0].email_2fa) {
                otpHeader.push('email')
                // generate otp
                const totpEmail = otp.generate(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                const totpSeconds = otp.getRemainingSeconds(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                // check header
                if (request.headers['x-email-otp']) {
                  if (request.headers['x-email-otp'] === totpEmail) {
                    // valid
                    otpStatus.push('email')
                  }
                } else {
                  otpErrHeader.push('x-email-otp')
                  // sending otp via email
                  const htmlEmailOTP = await server.view('email-otp', {
                    mail_subject: 'Verify your identity at ' + config.siteName,
                    mail_otp_code: totpEmail,
                    mail_otp_seconds: totpSeconds,
                    mail_sitename: config.siteName,
                    mail_baseurl: config.baseUrl,
                    mail_img_logo: config.logoEmail
                  })

                  await server.nodemailer.sendMail({
                    from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
                    to: result[0].email,
                    subject: 'Verify Your Identity at ' + config.siteName,
                    html: htmlEmailOTP
                  })
                }
              }
            }

            if (helper.getConfig('totp.authenticator.enable', false)) {
              if (result[0].ga_2fa) {
                otpHeader.push('ga')
                // generate otp
                const totpGA = otp.generate(result[0].username, result[0].ga_2fa_secret, 30)
                // check header
                if (request.headers['x-ga-otp']) {
                  if (request.headers['x-ga-otp'] === totpGA) {
                    // valid
                    otpStatus.push('ga')
                  }
                } else {
                  otpErrHeader.push('x-ga-otp')
                }
              }
            }

            if (otpErrHeader.length > 0) {
              return await reply.badRequest('OTP Required!', {
                required: otpErrHeader
              })
            } else {
              if (otpHeader.length !== otpStatus.length) {
                return await reply.unauthorized('OTP Code Expires!')
              }
            }

            // if valid then continue below
            etoken = server.jwt.sign({
              uid: result[0].id,
              unm: result[0].username,
              name: result[0].fullname,
              mail: result[0].email,
              role: result[0].role,
              gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(result[0].email)),
              hash: obase64.encode(result[0].role)
            })

            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // if user found, update value gravatar
              if (request.body.gravatar !== result[0].gravatar) {
                await User.update({
                  gravatar: decoded.gravatar
                }, {
                  where: {
                    id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }

              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create new value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_gitlab', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth gitlab success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Your account is suspended!', { success: false })
          }
        } else {
          reply.ok('Oauth gitlab failed! Your account already registered via different service!', { success: false })
        }
      } else {
        // if user not found, register it
        const timeNow = moment().valueOf()

        const body = {
          id: uuidv4(),
          gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(request.body.email)),
          username: request.body.username,
          fullname: request.body.fullname,
          email: request.body.email,
          hash: '',
          status: 1,
          method: 'oauth',
          service: 'gitlab',
          created_at: timeNow,
          modified_at: timeNow,
          created_at_month: moment(timeNow).format('MMMM'),
          created_at_year: parseInt(moment(timeNow).format('YYYY'))
        }

        const result = await User.count()

        if (result <= 0) {
          body.role = 'admin'
        } else {
          body.role = 'member'
        }

        // check email
        const isExist = await User.findAll({
          where: { email: request.body.email }
        })

        if (isExist && isExist.length === 0) {
          // standard user registration
          const result = User.create(body).catch(err => {
            return reply.sequelizeError(err)
          })
          if (result) {
            etoken = server.jwt.sign({
              uid: body.id,
              unm: body.username,
              name: body.fullname,
              mail: body.email,
              role: body.role,
              gravatar: body.gravatar,
              hash: obase64.encode(body.role)
            })
            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found in last_logins, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found in last_logins, create value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_gitlab', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth gitlab success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Failed to oauth gitlab!', { success: false })
          }
        } else {
          reply.ok('Oauth gitlab failed! Email address already registered via different service!', { success: false })
        }
      }
    } else {
      reply.ok('Failed to Oauth gitlab!', { success: false })
    }

    await reply
  })

  server.post('/api/oauth/facebook', { schema: schema.users }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return await reply.badRequest('Access token is required!', { success: false })
    }
    if (!config.oauth.facebook.enable) {
      return await reply.badRequest('Oauth facebook is disabled!', { success: false })
    }
    let isValid = false
    const xToken = request.headers['access-token']
    let xKey = ''

    try {
      xKey = obase64.decode(xToken)
      if (xKey === config.oauth.access_key) {
        isValid = true
      } else {
        let cached = await server.cacheman.get('oauth_token_' + xKey)
        if (cached === null || cached === undefined) {
          const verified = await _verifyKey(xKey)
          await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
          // refresh cached data
          cached = await server.cacheman.get('oauth_token_' + xKey)
        }
        isValid = cached
      }
    } catch (err) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    let etoken = ''

    const result = await User.findAll({
      where: { username: request.body.username }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result) {
      if (result.length > 0) {
        // if user found
        if (result[0].method === 'oauth' && result[0].service === 'facebook') {
          if (result[0].status) {
            // check otp
            const otpErrHeader = []
            const otpHeader = []
            const otpStatus = []

            if (helper.getConfig('totp.email.enable', false)) {
              if (result[0].email_2fa) {
                otpHeader.push('email')
                // generate otp
                const totpEmail = otp.generate(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                const totpSeconds = otp.getRemainingSeconds(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                // check header
                if (request.headers['x-email-otp']) {
                  if (request.headers['x-email-otp'] === totpEmail) {
                    // valid
                    otpStatus.push('email')
                  }
                } else {
                  otpErrHeader.push('x-email-otp')
                  // sending otp via email
                  const htmlEmailOTP = await server.view('email-otp', {
                    mail_subject: 'Verify your identity at ' + config.siteName,
                    mail_otp_code: totpEmail,
                    mail_otp_seconds: totpSeconds,
                    mail_sitename: config.siteName,
                    mail_baseurl: config.baseUrl,
                    mail_img_logo: config.logoEmail
                  })

                  await server.nodemailer.sendMail({
                    from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
                    to: result[0].email,
                    subject: 'Verify Your Identity at ' + config.siteName,
                    html: htmlEmailOTP
                  })
                }
              }
            }

            if (helper.getConfig('totp.authenticator.enable', false)) {
              if (result[0].ga_2fa) {
                otpHeader.push('ga')
                // generate otp
                const totpGA = otp.generate(result[0].username, result[0].ga_2fa_secret, 30)
                // check header
                if (request.headers['x-ga-otp']) {
                  if (request.headers['x-ga-otp'] === totpGA) {
                    // valid
                    otpStatus.push('ga')
                  }
                } else {
                  otpErrHeader.push('x-ga-otp')
                }
              }
            }

            if (otpErrHeader.length > 0) {
              return await reply.badRequest('OTP Required!', {
                required: otpErrHeader
              })
            } else {
              if (otpHeader.length !== otpStatus.length) {
                return await reply.unauthorized('OTP Code Expires!')
              }
            }

            // if valid then continue below
            etoken = server.jwt.sign({
              uid: result[0].id,
              unm: result[0].username,
              name: result[0].fullname,
              mail: result[0].email,
              role: result[0].role,
              gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(result[0].email)),
              hash: obase64.encode(result[0].role)
            })

            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // if user found, update value gravatar
              if (request.body.gravatar !== result[0].gravatar) {
                await User.update({
                  gravatar: decoded.gravatar
                }, {
                  where: {
                    id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }

              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create new value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_facebook', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth facebook success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Your account is suspended!', { success: false })
          }
        } else {
          reply.ok('Oauth facebook failed! Your account already registered via different service!', { success: false })
        }
      } else {
        // if user not found, register it
        const timeNow = moment().valueOf()

        const body = {
          id: uuidv4(),
          gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(request.body.email)),
          username: request.body.username,
          fullname: request.body.fullname,
          email: request.body.email,
          hash: '',
          status: 1,
          method: 'oauth',
          service: 'facebook',
          created_at: timeNow,
          modified_at: timeNow,
          created_at_month: moment(timeNow).format('MMMM'),
          created_at_year: parseInt(moment(timeNow).format('YYYY'))
        }

        const result = await User.count()

        if (result <= 0) {
          body.role = 'admin'
        } else {
          body.role = 'member'
        }

        // check email
        const isExist = await User.findAll({
          where: { email: request.body.email }
        })

        if (isExist && isExist.length === 0) {
          // standard user registration
          const result = User.create(body).catch(err => {
            return reply.sequelizeError(err)
          })
          if (result) {
            etoken = server.jwt.sign({
              uid: body.id,
              unm: body.username,
              name: body.fullname,
              mail: body.email,
              role: body.role,
              gravatar: body.gravatar,
              hash: obase64.encode(body.role)
            })
            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found in last_logins, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found in last_logins, create value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_facebook', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth facebook success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Failed to oauth facebook!', { success: false })
          }
        } else {
          reply.ok('Oauth facebook failed! Email address already registered via different service!', { success: false })
        }
      }
    } else {
      reply.ok('Failed to Oauth facebook!', { success: false })
    }

    await reply
  })

  server.post('/api/oauth/x', { schema: schema.users }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return await reply.badRequest('Access token is required!', { success: false })
    }
    if (!config.oauth.x.enable) {
      return await reply.badRequest('Oauth X is disabled!', { success: false })
    }
    let isValid = false
    const xToken = request.headers['access-token']
    let xKey = ''

    try {
      xKey = obase64.decode(xToken)
      if (xKey === config.oauth.access_key) {
        isValid = true
      } else {
        let cached = await server.cacheman.get('oauth_token_' + xKey)
        if (cached === null || cached === undefined) {
          const verified = await _verifyKey(xKey)
          await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
          // refresh cached data
          cached = await server.cacheman.get('oauth_token_' + xKey)
        }
        isValid = cached
      }
    } catch (err) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    let etoken = ''

    const result = await User.findAll({
      where: { username: request.body.username }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result) {
      if (result.length > 0) {
        // if user found
        if (result[0].method === 'oauth' && result[0].service === 'x') {
          if (result[0].status) {
            // check otp
            const otpErrHeader = []
            const otpHeader = []
            const otpStatus = []

            if (helper.getConfig('totp.email.enable', false)) {
              if (result[0].email_2fa) {
                otpHeader.push('email')
                // generate otp
                const totpEmail = otp.generate(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                const totpSeconds = otp.getRemainingSeconds(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                // check header
                if (request.headers['x-email-otp']) {
                  if (request.headers['x-email-otp'] === totpEmail) {
                    // valid
                    otpStatus.push('email')
                  }
                } else {
                  otpErrHeader.push('x-email-otp')
                  // sending otp via email
                  const htmlEmailOTP = await server.view('email-otp', {
                    mail_subject: 'Verify your identity at ' + config.siteName,
                    mail_otp_code: totpEmail,
                    mail_otp_seconds: totpSeconds,
                    mail_sitename: config.siteName,
                    mail_baseurl: config.baseUrl,
                    mail_img_logo: config.logoEmail
                  })

                  await server.nodemailer.sendMail({
                    from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
                    to: result[0].email,
                    subject: 'Verify Your Identity at ' + config.siteName,
                    html: htmlEmailOTP
                  })
                }
              }
            }

            if (helper.getConfig('totp.authenticator.enable', false)) {
              if (result[0].ga_2fa) {
                otpHeader.push('ga')
                // generate otp
                const totpGA = otp.generate(result[0].username, result[0].ga_2fa_secret, 30)
                // check header
                if (request.headers['x-ga-otp']) {
                  if (request.headers['x-ga-otp'] === totpGA) {
                    // valid
                    otpStatus.push('ga')
                  }
                } else {
                  otpErrHeader.push('x-ga-otp')
                }
              }
            }

            if (otpErrHeader.length > 0) {
              return await reply.badRequest('OTP Required!', {
                required: otpErrHeader
              })
            } else {
              if (otpHeader.length !== otpStatus.length) {
                return await reply.unauthorized('OTP Code Expires!')
              }
            }

            // if valid then continue below
            etoken = server.jwt.sign({
              uid: result[0].id,
              unm: result[0].username,
              name: result[0].fullname,
              mail: result[0].email,
              role: result[0].role,
              gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(result[0].email)),
              hash: obase64.encode(result[0].role)
            })

            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // if user found, update value gravatar
              if (request.body.gravatar !== result[0].gravatar) {
                await User.update({
                  gravatar: decoded.gravatar
                }, {
                  where: {
                    id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }

              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create new value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_x', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth X success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Your account is suspended!', { success: false })
          }
        } else {
          reply.ok('Oauth X failed! Your account already registered via different service!', { success: false })
        }
      } else {
        // if user not found, register it
        const timeNow = moment().valueOf()

        const body = {
          id: uuidv4(),
          gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(request.body.email)),
          username: request.body.username,
          fullname: request.body.fullname,
          email: request.body.email,
          hash: '',
          status: 1,
          method: 'oauth',
          service: 'x',
          created_at: timeNow,
          modified_at: timeNow,
          created_at_month: moment(timeNow).format('MMMM'),
          created_at_year: parseInt(moment(timeNow).format('YYYY'))
        }

        const result = await User.count()

        if (result <= 0) {
          body.role = 'admin'
        } else {
          body.role = 'member'
        }

        // check email
        const isExist = await User.findAll({
          where: { email: request.body.email }
        })

        if (isExist && isExist.length === 0) {
          // standard user registration
          const result = User.create(body).catch(err => {
            return reply.sequelizeError(err)
          })
          if (result) {
            etoken = server.jwt.sign({
              uid: body.id,
              unm: body.username,
              name: body.fullname,
              mail: body.email,
              role: body.role,
              gravatar: body.gravatar,
              hash: obase64.encode(body.role)
            })
            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found in last_logins, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found in last_logins, create value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_x', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth X success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Failed to oauth X!', { success: false })
          }
        } else {
          reply.ok('Oauth X failed! Email address already registered via different service!', { success: false })
        }
      }
    } else {
      reply.ok('Failed to Oauth X!', { success: false })
    }

    await reply
  })

  server.post('/api/oauth/entra', { schema: schema.users }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return await reply.badRequest('Access token is required!', { success: false })
    }
    if (!config.oauth.entra.enable) {
      return await reply.badRequest('Oauth Microsoft Entra ID is disabled!', { success: false })
    }
    let isValid = false
    const xToken = request.headers['access-token']
    let xKey = ''

    try {
      xKey = obase64.decode(xToken)
      if (xKey === config.oauth.access_key) {
        isValid = true
      } else {
        let cached = await server.cacheman.get('oauth_token_' + xKey)
        if (cached === null || cached === undefined) {
          const verified = await _verifyKey(xKey)
          await server.cacheman.set('oauth_token_' + xKey, verified, config.cache.ttl.master_data)
          // refresh cached data
          cached = await server.cacheman.get('oauth_token_' + xKey)
        }
        isValid = cached
      }
    } catch (err) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return await reply.badRequest('Wrong access token!', { success: false })
    }

    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    let etoken = ''

    const result = await User.findAll({
      where: { username: request.body.username }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result) {
      if (result.length > 0) {
        // if user found
        if (result[0].method === 'oauth' && result[0].service === 'entra') {
          if (result[0].status) {
            // check otp
            const otpErrHeader = []
            const otpHeader = []
            const otpStatus = []

            if (helper.getConfig('totp.email.enable', false)) {
              if (result[0].email_2fa) {
                otpHeader.push('email')
                // generate otp
                const totpEmail = otp.generate(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                const totpSeconds = otp.getRemainingSeconds(result[0].username, result[0].email_2fa_secret, helper.getConfig('totp.email.period', 300))
                // check header
                if (request.headers['x-email-otp']) {
                  if (request.headers['x-email-otp'] === totpEmail) {
                    // valid
                    otpStatus.push('email')
                  }
                } else {
                  otpErrHeader.push('x-email-otp')
                  // sending otp via email
                  const htmlEmailOTP = await server.view('email-otp', {
                    mail_subject: 'Verify your identity at ' + config.siteName,
                    mail_otp_code: totpEmail,
                    mail_otp_seconds: totpSeconds,
                    mail_sitename: config.siteName,
                    mail_baseurl: config.baseUrl,
                    mail_img_logo: config.logoEmail
                  })

                  await server.nodemailer.sendMail({
                    from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
                    to: result[0].email,
                    subject: 'Verify Your Identity at ' + config.siteName,
                    html: htmlEmailOTP
                  })
                }
              }
            }

            if (helper.getConfig('totp.authenticator.enable', false)) {
              if (result[0].ga_2fa) {
                otpHeader.push('ga')
                // generate otp
                const totpGA = otp.generate(result[0].username, result[0].ga_2fa_secret, 30)
                // check header
                if (request.headers['x-ga-otp']) {
                  if (request.headers['x-ga-otp'] === totpGA) {
                    // valid
                    otpStatus.push('ga')
                  }
                } else {
                  otpErrHeader.push('x-ga-otp')
                }
              }
            }

            if (otpErrHeader.length > 0) {
              return await reply.badRequest('OTP Required!', {
                required: otpErrHeader
              })
            } else {
              if (otpHeader.length !== otpStatus.length) {
                return await reply.unauthorized('OTP Code Expires!')
              }
            }

            // if valid then continue below
            etoken = server.jwt.sign({
              uid: result[0].id,
              unm: result[0].username,
              name: result[0].fullname,
              mail: result[0].email,
              role: result[0].role,
              gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(result[0].email)),
              hash: obase64.encode(result[0].role)
            })

            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // if user found, update value gravatar
              if (request.body.gravatar !== result[0].gravatar) {
                await User.update({
                  gravatar: decoded.gravatar
                }, {
                  where: {
                    id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }

              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found, create new value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_entra', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth Microsoft Entra ID success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Your account is suspended!', { success: false })
          }
        } else {
          reply.ok('Oauth Microsoft Entra ID failed! Your account already registered via different service!', { success: false })
        }
      } else {
        // if user not found, register it
        const timeNow = moment().valueOf()

        const body = {
          id: uuidv4(),
          gravatar: (request.body.gravatar ? request.body.gravatar : helper.generateAvatar(request.body.email)),
          username: request.body.username,
          fullname: request.body.fullname,
          email: request.body.email,
          hash: '',
          status: 1,
          method: 'oauth',
          service: 'entra',
          created_at: timeNow,
          modified_at: timeNow,
          created_at_month: moment(timeNow).format('MMMM'),
          created_at_year: parseInt(moment(timeNow).format('YYYY'))
        }

        const result = await User.count()

        if (result <= 0) {
          body.role = 'admin'
        } else {
          body.role = 'member'
        }

        // check email
        const isExist = await User.findAll({
          where: { email: request.body.email }
        })

        if (isExist && isExist.length === 0) {
          // standard user registration
          const result = User.create(body).catch(err => {
            return reply.sequelizeError(err)
          })
          if (result) {
            etoken = server.jwt.sign({
              uid: body.id,
              unm: body.username,
              name: body.fullname,
              mail: body.email,
              role: body.role,
              gravatar: body.gravatar,
              hash: obase64.encode(body.role)
            })
            server.jwt.verify(etoken, async function (err, decoded) {
              if (err) {
                return reply.badRequest(err.message, { success: false })
              };
              // last login
              // find user
              const clogin = await LastLogin.findOne({
                where: {
                  user_id: decoded.uid
                }
              }).catch(err => {
                return reply.sequelizeError(err)
              })
              if (clogin) {
                // if user found in last_logins, update value last login
                await LastLogin.update({
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }, {
                  where: {
                    user_id: decoded.uid
                  }
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              } else {
                // if user not found in last_logins, create value last login
                await LastLogin.create({
                  user_id: decoded.uid,
                  username: decoded.unm,
                  email: decoded.mail,
                  gravatar: decoded.gravatar,
                  login_at: moment().valueOf()
                }).catch(err => {
                  return reply.sequelizeError(err)
                })
              }
              _sendWebhook('oauth_entra', {
                success: true,
                username: decoded.unm,
                email: decoded.mail,
                token: etoken,
                expire: (decoded.exp * 1000)
              }, xKey, server)
              return await reply.ok('Oauth Microsoft Entra ID success!', { success: true, token: etoken, expire: (decoded.exp * 1000) })
            })
          } else {
            reply.ok('Failed to oauth Microsoft Entra ID!', { success: false })
          }
        } else {
          reply.ok('Oauth Microsoft Entra ID failed! Email address already registered via different service!', { success: false })
        }
      }
    } else {
      reply.ok('Failed to Oauth Microsoft Entra ID!', { success: false })
    }

    await reply
  })
}

module.exports = apiRoute
