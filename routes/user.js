'use strict'
const moment = require('moment')
const { Op } = require('sequelize')
const { v4: uuidv4 } = require('uuid')
const FlyJson = require('fly-json-odm')
const helper = require('../lib/helper')
const config = require('../config')
const password = require('../lib/password')
const obase64 = require('../lib/obase64')
const otp = require('../lib/otp')
const schema = require('../schemas/user')
const authSchema = require('../schemas/auth')
const { db, User } = require('../models/user')
const { DataSSO } = require('../models/data_sso')
const { LogWebhook } = require('../models/log_webhook')
const { ForgotPassword } = require('../models/forgot_password')
const { ActivationUser } = require('../models/activation_user')
const { LastLogin } = require('../models/last_login')
const axios = require('axios')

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

function _isObject (value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date) && !(value instanceof String)
}

async function apiRoute (server, options) {
  server.post('/api/user/register', { schema: schema.register }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    const timeNow = moment().valueOf()

    const body = {
      id: uuidv4(),
      username: request.body.username,
      gravatar: helper.generateAvatar(request.body.email),
      fullname: request.body.name,
      email: request.body.email,
      hash: await password.generate(request.body.password),
      status: 1,
      method: 'internal',
      service: 'internal',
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

    const isExist = await User.findAll({
      where: {
        [Op.or]: [
          { username: request.body.username },
          { username: request.body.email }
        ]
      }
    })

    if (isExist && isExist.length === 0) {
      if (config.useActivationUser) {
        // check if user ever made a registration before?
        const vuser = await ActivationUser.findAll({
          where: {
            username: request.body.username,
            status: 0,
            expired_at: {
              [Op.gte]: moment().valueOf()
            }
          },
          order: [['created_at', 'desc']]
        }).catch(err => {
          return reply.sequelizeError(err)
        })
        if (vuser && vuser.length > 0) {
          // just resend email
          const htmlEmail = await server.view('email-activation', {
            mail_subject: 'User Activation at ' + config.siteName,
            mail_activation_link: config.baseUrl + '/user-activation/' + vuser[0].id,
            mail_sitename: config.siteName,
            mail_baseurl: config.baseUrl,
            mail_img_logo: config.logoEmail
          })

          server.nodemailer.sendMail({
            from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
            to: body.email,
            subject: 'User Activation at ' + config.siteName,
            html: htmlEmail
          }, (err, info) => {
            if (err) {
              return reply.badRequest('Send Email Failed!', { error: err })
            }
            reply.ok('Activation link already resend to your email.', { success: true })
          })
        } else {
          // create new waiting user
          const cbody = {
            id: body.id,
            username: body.username,
            data: JSON.stringify(body),
            status: 0,
            created_at: body.created_at,
            modified_at: body.modified_at,
            expired_at: moment(body.created_at).add((60 * 60 * 24 * 3), 'seconds').valueOf() // expired in 3days
          }
          const cuser = await ActivationUser.create(cbody).catch(err => {
            return reply.sequelizeError(err)
          })
          if (cuser) {
            // sending email
            const htmlEmail = await server.view('email-activation', {
              mail_subject: 'User Activation at ' + config.siteName,
              mail_activation_link: config.baseUrl + '/user-activation/' + body.id,
              mail_sitename: config.siteName,
              mail_baseurl: config.baseUrl,
              mail_img_logo: config.logoEmail
            })

            server.nodemailer.sendMail({
              from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
              to: body.email,
              subject: 'User Activation at ' + config.siteName,
              html: htmlEmail
            }, (err, info) => {
              if (err) {
                return reply.badRequest('Send Email Failed!', { error: err })
              }
              reply.ok('Activation link has already sent to your email.', { success: true })
            })
          }
        }
      } else {
        // standard user registration
        const result = User.create(body).catch(err => {
          return reply.sequelizeError(err)
        })
        if (result) {
          reply.ok('Register new user success!', { success: true })
        } else {
          reply.ok('Failed to register new user!', { success: false })
        }
      }
    } else {
      reply.ok('Register new user failed! Username or email address already exists!', { success: false })
    }

    await reply
  })

  server.post('/api/user/activation', { schema: schema.activation }, async (request, reply) => {
    const found = await ActivationUser.findAll({
      where: {
        [Op.and]: [
          { id: request.body.id },
          { status: 0 }
        ]
      }
    }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found && found.length > 0) {
      const body = JSON.parse(found[0].data)
      // create new user
      const registered = User.create(body).catch(err => {
        return reply.sequelizeError(err)
      })

      if (registered) {
        // delete current user
        const deleted = await ActivationUser.destroy({
          where: {
            username: body.username
          }
        }).catch(err => {
          return reply.sequelizeError(err)
        })
        if (deleted) {
          // cleanup
          ActivationUser.destroy({
            expired_at: {
              [Op.lte]: moment().valueOf()
            }
          }).catch(err => {
            return reply.sequelizeError(err)
          })
          reply.ok('Activation success, now you can login!', { success: true })
        }
      } else {
        reply.ok('Activation failed!', { success: false })
      }
    } else {
      reply.ok('Activation failed! User not found or already activated.', { success: false })
    }

    await reply
  })

  server.post('/api/user/login', { schema: schema.login }, async (request, reply) => {
    if (request.headers['access-token'] === '') {
      return reply.badRequest('Access token is required!', { success: false })
    }

    let xKey = ''
    let isValid = false
    const xToken = request.headers['access-token']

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
      return reply.badRequest('Wrong access token!', { success: false })
    }

    if (!isValid) {
      return reply.badRequest('Wrong access token!', { success: false })
    }

    let etoken = ''

    const result = await User.findAll({
      where: {
        [Op.or]: [
          { username: request.body.username },
          { email: request.body.username }
        ]
      }
    })
      .catch(err => {
        return reply.sequelizeError(err)
      })

    if (result && result.length > 0) {
      if (result[0].status) {
        etoken = server.jwt.sign({
          uid: result[0].id,
          unm: result[0].username,
          name: (result[0].fullname ? result[0].fullname : result[0].username),
          mail: result[0].email,
          role: result[0].role,
          gravatar: (result[0].gravatar ? result[0].gravatar : helper.generateAvatar(result[0].email)),
          hash: obase64.encode(result[0].role)
        })

        const pass = await password.compare(request.body.password, result[0].hash).catch(err => {
          return reply.error(err.message)
        })

        if (pass) {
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

          // verify jwt
          server.jwt.verify(etoken, async function (err, decoded) {
            if (err) {
              return reply.badRequest(err.message, { success: pass })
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
            _sendWebhook('internal_login', {
              success: pass,
              username: decoded.unm,
              email: decoded.mail,
              token: etoken,
              expire: (decoded.exp * 1000)
            }, xKey, server)
            return await reply.ok('Login user success!', { success: pass, token: etoken, expire: (decoded.exp * 1000) })
          })
        } else {
          reply.ok('Wrong username or password!', { success: false })
        }
      } else {
        reply.ok('Your account is suspended!', { success: false })
      }
    } else {
      reply.ok('Wrong username or password!', { success: false })
    }

    await reply
  })

  server.post('/api/user/2fa/email/resend/public', {
    schema: {
      body: schema.resendEmail2FA
    }
  }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    const found = await User.findOne({ where: { username: request.body.username } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      // generate otp
      const totpEmail = otp.generate(found.username, found.email_2fa_secret, helper.getConfig('totp.email.period', 300))
      const totpSeconds = otp.getRemainingSeconds(found.username, found.email_2fa_secret, helper.getConfig('totp.email.period', 300))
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
        to: found.email,
        subject: 'Verify Your Identity at ' + config.siteName,
        html: htmlEmailOTP
      })

      reply.ok('OTP already sent to your email!', {
        success: true,
        cooldown: totpSeconds
      })
    } else {
      reply.forbidden('Invalid token!')
    }

    await reply
  })

  server.post('/api/user/2fa/info', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      const objData = []
      if (helper.getConfig('totp.email.enable', false)) {
        objData.push({
          type: 'Email',
          status: found.email_2fa,
          activation: (found.email_2fa_secret !== null && found.email_2fa_secret !== '') ? 1 : 0,
          can_be_removed: (found.email_2fa_secret !== null && found.email_2fa_secret !== '' && found.email_2fa === 0) ? 1 : 0
        })
      }
      if (helper.getConfig('totp.authenticator.enable', false)) {
        objData.push({
          type: 'Authenticator',
          status: found.ga_2fa,
          activation: (found.ga_2fa_secret !== null && found.ga_2fa_secret !== '') ? 1 : 0,
          can_be_removed: (found.ga_2fa_secret !== null && found.ga_2fa_secret !== '' && found.ga_2fa === 0) ? 1 : 0
        })
      }
      reply.ok('Successfully get 2FA information', {
        success: true,
        data: objData
      })
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }

    await reply
  })

  server.post('/api/user/2fa/reset/all', {
    schema: {
      headers: authSchema.auth,
      body: schema.reset2FA
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    const found = await User.findOne({ where: { username: request.body.username } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      // reset 2FA
      const query = {
        email_2fa: 0,
        email_2fa_secret: '',
        ga_2fa: 0,
        ga_2fa_secret: '',
        modified_at: moment().valueOf()
      }
      // set secret
      const updated = await User.update(query, { where: { username: request.body.username } }).catch(err => {
        return reply.sequelizeError(err)
      })

      if (updated) {
        reply.ok('2FA has been reset successfully', { success: true })
      } else {
        reply.ok('Failed to reset 2FA', { success: false })
      }
    } else {
      reply.forbidden('User not found!', { success: false })
    }

    await reply
  })

  server.post('/api/user/2fa/email/status/update', {
    schema: {
      headers: authSchema.auth,
      body: schema.status2FA
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      // activate 2FA email
      const query = {
        modified_at: moment().valueOf()
      }

      // auto generate for the first time
      let totpSecret = ''
      if (found.email_2fa_secret === undefined || found.email_2fa_secret === null || found.email_2fa_secret === '') {
        totpSecret = otp.generateBase32Secret()
        query.email_2fa_secret = totpSecret
      } else {
        totpSecret = found.email_2fa_secret
      }

      // set secret
      await User.update(query, { where: { id: decoded.uid } }).catch(err => {
        return reply.sequelizeError(err)
      })

      // generate otp
      const totpEmail = otp.generate(found.username, totpSecret, helper.getConfig('totp.email.period', 300))
      const totpSeconds = otp.getRemainingSeconds(found.username, totpSecret, helper.getConfig('totp.email.period', 300))
      // check header
      if (request.headers['x-email-otp']) {
        if (request.headers['x-email-otp'] === totpEmail) {
          // valid
          query.email_2fa = request.body.status
          const updated = await User.update(query, { where: { id: decoded.uid } }).catch(err => {
            return reply.sequelizeError(err)
          })

          if (updated) {
            let status = 'Updated!'
            let statussuccess = false
            switch (request.body.status) {
              case 0:
                status = 'Deactivated!'
                break
              case 1:
                status = 'Activated!'
                statussuccess = true
                break
            }
            reply.ok('2FA email is successfully ' + status, { success: true, status: statussuccess })
          } else {
            reply.ok('Failed to activate 2FA email!', { success: false })
          }
        } else {
          reply.unauthorized('OTP Code Expires!', { success: false })
        }
      } else {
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
          to: found.email,
          subject: 'Verify Your Identity at ' + config.siteName,
          html: htmlEmailOTP
        })

        return await reply.badRequest('OTP Required! We already sent you an OTP via email.', {
          success: false,
          required: ['x-email-otp'],
          seconds: totpSeconds
        })
      }
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }
    await reply
  })

  server.post('/api/user/2fa/email/resend', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      // generate otp
      const totpEmail = otp.generate(found.username, found.email_2fa_secret, helper.getConfig('totp.email.period', 300))
      const totpSeconds = otp.getRemainingSeconds(found.username, found.email_2fa_secret, helper.getConfig('totp.email.period', 300))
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
        to: found.email,
        subject: 'Verify Your Identity at ' + config.siteName,
        html: htmlEmailOTP
      })

      reply.ok('OTP already sent to your email!')
    } else {
      reply.forbidden('Invalid token!')
    }

    await reply
  })

  server.post('/api/user/2fa/email/reset', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      if (found.email_2fa === 0) {
        // reset 2FA email
        const query = {
          email_2fa_secret: '',
          modified_at: moment().valueOf()
        }
        // set secret
        const updated = await User.update(query, { where: { id: decoded.uid } }).catch(err => {
          return reply.sequelizeError(err)
        })

        if (updated) {
          reply.ok('2FA Email has been reset successfully', { success: true })
        } else {
          reply.ok('Failed to reset 2FA Email', { success: false })
        }
      } else {
        reply.ok('Failed to reset 2FA Email. Status still active!', { success: false })
      }
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }

    await reply
  })

  server.post('/api/user/2fa/ga/generate', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      const base32Secret = otp.generateBase32Secret()
      const obj = {
        success: true,
        data: {
          secret: base32Secret,
          uri: otp.getURI(found.username, base32Secret),
          seconds: otp.getRemainingSeconds(found.username, base32Secret)
        }
      }

      reply.ok('Successfully generate 2FA for Authenticator', obj)
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }

    await reply
  })

  server.post('/api/user/2fa/ga/activation', {
    schema: {
      headers: authSchema.auth,
      body: schema.activation2FAGA
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      const totpGA = otp.generate(found.username, request.body.secret)
      if (totpGA === request.body.otp_code) {
        // activate 2FA with Authenticator
        const query = {
          ga_2fa: 1,
          ga_2fa_secret: request.body.secret,
          modified_at: moment().valueOf()
        }

        // set secret
        const updated = await User.update(query, { where: { id: decoded.uid } }).catch(err => {
          return reply.sequelizeError(err)
        })

        if (updated) {
          reply.ok('2FA with Authenticator is successfully Activated!', { success: true })
        } else {
          reply.ok('Failed to activate 2FA with Authenticator!', { success: false })
        }
      } else {
        reply.unauthorized('OTP Code Expires!', { success: false })
      }
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }

    await reply
  })

  server.post('/api/user/2fa/ga/status/update', {
    schema: {
      headers: authSchema.auth,
      body: schema.status2FAGA
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      // activate 2FA email
      const query = {
        ga_2fa: request.body.status,
        modified_at: moment().valueOf()
      }

      const totpGA = otp.generate(found.username, found.ga_2fa_secret)
      if (totpGA === request.body.otp_code) {
        // valid
        const updated = await User.update(query, { where: { id: decoded.uid } }).catch(err => {
          return reply.sequelizeError(err)
        })

        if (updated) {
          let status = 'Updated!'
          let statussuccess = false
          switch (request.body.status) {
            case 0:
              status = 'Deactivated!'
              break
            case 1:
              status = 'Activated!'
              statussuccess = true
              break
          }
          reply.ok('2FA with Authenticator is successfully ' + status, { success: true, status: statussuccess })
        } else {
          reply.ok('Failed to activate 2FA with Authenticator!', { success: false })
        }
      } else {
        reply.unauthorized('OTP Code Expires!', { success: false })
      }
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }

    await reply
  })

  server.post('/api/user/2fa/ga/reset', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      if (found.ga_2fa === 0) {
        // reset 2FA Authenticator
        const query = {
          ga_2fa_secret: '',
          modified_at: moment().valueOf()
        }
        // set secret
        const updated = await User.update(query, { where: { id: decoded.uid } }).catch(err => {
          return reply.sequelizeError(err)
        })

        if (updated) {
          reply.ok('2FA Authenticator has been reset successfully', { success: true })
        } else {
          reply.ok('Failed to reset 2FA Authenticator', { success: false })
        }
      } else {
        reply.ok('Failed to reset 2FA Authenticator. Status still active!', { success: false })
      }
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }

    await reply
  })

  server.get('/api/user/check-username/:username', { schema: schema.checkUsername }, async (request, reply) => {
    const result = await User.findAll({ where: { username: request.params.username } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (result) {
      reply.ok((result.length > 0) ? 'Username is not available!' : 'Username is OK!', {
        data: {
          total: result.length
        }
      })
    }

    await reply
  })

  server.get('/api/user/check-email/:email', { schema: schema.checkEmail }, async (request, reply) => {
    const result = await User.findAll({ where: { email: request.params.email } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (result) {
      reply.ok((result.length > 0) ? 'Email address is not available!' : 'Email address is OK!', {
        data: {
          total: result.length
        }
      })
    }

    await reply
  })

  server.post('/api/user/generate-reset-password', { schema: schema.forgotPassword }, async (request, reply) => {
    const forgotpass = {
      id: uuidv4(),
      status: 0,
      created_at: moment().valueOf(),
      expired_at: moment().add((60 * 60 * 24 * 3), 'seconds').valueOf() // expired in 3days
    }

    const result = await User.findOne({ where: { email: request.body.email } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (result) {
      forgotpass.user_id = result.id
      const done = await ForgotPassword.create(forgotpass).catch(err => {
        return reply.sequelizeError(err)
      })

      if (done) {
        const htmlEmail = await server.view('email-reset', {
          mail_subject: 'Link Reset Password at ' + config.siteName,
          mail_reset_id: done.id,
          mail_reset_link: config.baseUrl + '/reset-password/' + done.id,
          mail_sitename: config.siteName,
          mail_baseurl: config.baseUrl,
          mail_img_logo: config.logoEmail
        })

        server.nodemailer.sendMail({
          from: '"' + config.siteName + '" <' + config.nodeMailerTransport.auth.user + '>',
          to: result.email,
          subject: 'Link Reset Password at ' + config.siteName,
          html: htmlEmail
        }, (err, info) => {
          if (err) {
            return reply.badRequest('Send Message Failed!', { error: err })
          }
          reply.ok('Reset password link has already sent to your email.', { success: true })
        })
      }
    } else {
      reply.ok('Email address is not exists.', { success: false })
    }

    await reply
  })

  server.post('/api/user/reset-password', { schema: schema.resetPassword }, async (request, reply) => {
    const result = await ForgotPassword.findAll({
      where: {
        [Op.and]: [
          { id: request.body.id },
          { status: 0 }
        ]
      }
    }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (result && result.length > 0) {
      // find user and update
      const done = await User.update({
        hash: await password.generate(request.body.password),
        modified_at: moment().valueOf()
      }, { where: { id: result[0].user_id } }).catch(err => {
        return reply.sequelizeError(err)
      })

      if (done) {
        // reupdate to make expired this request reset password
        const reupdate = await ForgotPassword.update({
          status: 1
        }, { where: { id: request.body.id } }).catch(err => {
          return reply.sequelizeError(err)
        })

        if (reupdate) {
          reply.ok('Your password has been successfully changed!', { success: true })
        } else {
          reply.ok('Failed to reset your password! Please contact us, something went wrong and we need more futher information from you.', { success: false })
        }
      } else {
        reply.ok('Failed to reset your password! Please contact us, something went wrong and we need more futher information from you.', { success: false })
      }
    } else {
      reply.ok('The request to reset password has been expired!', { success: false })
    }

    await reply
  })

  server.post('/api/user/change-password', {
    schema: {
      headers: authSchema.auth,
      body: schema.changePassword
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    const found = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (found) {
      // compare password
      const pass = await password.compare(request.body.oldpassword, found.hash).catch(err => {
        return reply.error(err.message)
      })

      if (pass) {
        // update password
        const updated = await User.update({
          hash: await password.generate(request.body.newpassword),
          modified_at: moment().valueOf()
        }, { where: { id: decoded.uid } }).catch(err => {
          return reply.sequelizeError(err)
        })
        if (updated) {
          reply.ok('Your password successfully changed!', { success: true, data: updated })
        } else {
          reply.ok('Failed to change your password!', { success: false })
        }
      } else {
        reply.ok('Your old password is wrong!', { success: false })
      }
    } else {
      reply.forbidden('Invalid token!', { success: false })
    }

    await reply
  })

  server.post('/api/user/my-profile', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    // update profile
    let profile = await User.findOne({ where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (profile) {
      profile.hash = undefined
      profile.email_2fa = undefined
      profile.email_2fa_secret = undefined
      profile.ga_2fa = undefined
      profile.ga_2fa_secret = undefined
      profile.data = JSON.parse(profile.data)
      profile = JSON.parse(JSON.stringify(profile))
      profile.gravatar = (profile.gravatar ? profile.gravatar : helper.generateAvatar(profile.email))
      reply.ok('Get my profile successfully!', { success: true, data: profile })
    } else {
      reply.ok('Failed to get my profile!', { success: false })
    }

    await reply
  })

  server.post('/api/user/my-profile/update', {
    schema: {
      headers: authSchema.auth,
      body: schema.editProfile
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])

    // update profile
    const query = {
      fullname: request.body.fullname,
      modified_at: moment().valueOf()
    }

    // get current user data
    const olduserdata = await User.findAll({
      where: {
        id: decoded.uid
      }
    }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (request.body.data && _isObject(request.body.data)) {
      let newuserdata = {}

      if (olduserdata && olduserdata.length > 0) {
        if ((Object.keys(request.body.data).length === 0 && request.body.data.constructor === Object)) {
          // do nothing
        } else {
          if (olduserdata[0].data && _isObject(olduserdata[0].data)) {
            newuserdata = Object.assign(olduserdata[0].data, request.body.data)
          } else {
            newuserdata = Object.assign({}, request.body.data)
          }
        }
      }
      query.data = JSON.stringify(newuserdata)
    }

    // update email when asked by user
    const emailexist = await User.findAll({
      where: {
        email: request.body.email,
        id: { [Op.ne]: decoded.uid }
      }
    }).catch(err => {
      return reply.sequelizeError(err)
    })

    // if there is no email exist, replace it with the new one
    // if email is exist, skip it
    if (emailexist && emailexist.length === 0) {
      if (!helper.validateEmail(request.body.email)) {
        return await reply.unprocessableEntity('Email is in wrong formatted')
      }
      query.email = request.body.email
      query.gravatar = helper.generateAvatar(request.body.email)
    }

    const updated = await User.update(query, { where: { id: decoded.uid } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (updated) {
      updated.hash = undefined
      updated.email_2fa = undefined
      updated.email_2fa_secret = undefined
      updated.ga_2fa = undefined
      updated.ga_2fa_secret = undefined
      // delete cache
      server.cacheman.del('public_profile_' + decoded.unm)
      reply.ok('Your profile successfully updated!', { success: true, data: updated })
    } else {
      reply.ok('Failed to update your profile!', { success: false })
    }

    await reply
  })

  server.post('/api/user/my-profile/suspend', {
    schema: {
      headers: authSchema.auth,
      body: schema.suspendUser
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    // update profile
    const query = {
      username: request.body.username,
      status: 0,
      modified_at: moment().valueOf()
    }

    const userexist = await User.findAll({
      where: {
        username: request.body.username,
        id: decoded.uid
      }
    }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (userexist && userexist.length > 0) {
      const updated = await User.update(query, { where: { id: decoded.uid } }).catch(err => {
        return reply.sequelizeError(err)
      })

      if (updated) {
        // delete cache
        server.cacheman.del('public_profile_' + decoded.unm)
        reply.ok('Your profile successfully suspended!', { success: true, data: updated })
      } else {
        reply.ok('Failed to suspend your profile!', { success: false })
      }
    } else {
      reply.ok('Failed to suspend your profile!', { success: false })
    }

    await reply
  })

  server.get('/api/user/profile/:username', {
    schema: schema.getProfile
  }, async (request, reply) => {
    const _keycache = 'public_profile_' + request.params.username
    let cached = await server.cacheman.get(_keycache)
    if (cached === null || cached === undefined) {
      // get profile
      const profile = await User.findOne({
        where: {
          username: request.params.username
        }
      }).catch(err => {
        return reply.sequelizeError(err)
      })
      if (profile) {
        const gravatar = (profile.gravatar ? profile.gravatar : helper.generateAvatar(profile.email))
        profile.id = undefined
        profile.hash = undefined
        profile.email = undefined
        profile.role = undefined
        profile.email_2fa = undefined
        profile.email_2fa_secret = undefined
        profile.ga_2fa = undefined
        profile.ga_2fa_secret = undefined
        const nosql = new FlyJson()
        const nprofile = JSON.parse(nosql.safeStringify(profile))
        nprofile.data = JSON.parse(nprofile.data)
        nprofile.gravatar = gravatar
        await server.cacheman.set(_keycache, { success: true, data: nprofile }, config.cache.ttl.public_profile)
      } else {
        await server.cacheman.set(_keycache, { success: false }, config.cache.ttl.public_profile)
      }
      // refresh cached data
      cached = await server.cacheman.get(_keycache)
    }
    if (cached.success) {
      reply.ok('Get user profile successfully!', cached)
    } else {
      reply.ok('User Not Found!', cached)
    }

    await reply
  })

  server.post('/api/user/add', {
    schema: {
      headers: authSchema.auth,
      body: schema.addUser
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    const timeNow = moment().valueOf()
    const user = {
      id: uuidv4(),
      username: request.body.username,
      email: request.body.email,
      gravatar: helper.generateAvatar(request.body.email),
      role: request.body.role,
      hash: await password.generate(request.body.password),
      method: 'internal',
      service: 'internal',
      status: 1,
      created_at: timeNow,
      modified_at: timeNow
    }

    const isExist = await User.findAll({
      where: {
        [Op.or]: [
          { username: request.body.username },
          { email: request.body.email }
        ]
      }
    }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (isExist && isExist.length === 0) {
      const result = await User.create(user).catch(err => {
        return reply.sequelizeError(err)
      })

      if (result) {
        reply.ok('Add new user success!', { success: true })
      } else {
        reply.ok('Failed to add new user!', { success: false })
      }
    } else {
      reply.ok('Failed to add new user. Username or email already exists!', { success: false })
    }

    await reply
  })

  server.post('/api/user/update', {
    schema: {
      headers: authSchema.auth,
      body: schema.updateUser
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    if (!helper.validateEmail(request.body.email)) {
      return await reply.unprocessableEntity('Email is in wrong formatted')
    }

    const isExist = await User.findAll({
      where: {
        email: request.body.email,
        username: { [Op.not]: request.body.username }
      }
    })

    if (isExist && isExist.length === 0) {
      // update user
      const updated = await User.update({
        email: request.body.email,
        role: request.body.role,
        status: request.body.status,
        modified_at: moment().valueOf()
      }, { where: { username: request.body.username } }).catch(err => {
        return reply.sequelizeError(err)
      })

      if (updated) {
        updated.hash = undefined
        updated.email_2fa = undefined
        updated.email_2fa_secret = undefined
        updated.ga_2fa = undefined
        updated.ga_2fa_secret = undefined
        // delete cache
        server.cacheman.del('public_profile_' + request.body.username)
        reply.ok('User successfully updated!', { success: true, data: updated })
      } else {
        reply.ok('Failed to update user!', { success: false })
      }
    } else {
      reply.ok('Update user failed! Email address already exists!', { success: false })
    }

    await reply
  })

  server.post('/api/user/status/update', {
    schema: {
      headers: authSchema.auth,
      body: schema.updateStatusUser
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    // update user
    const updated = await User.update({
      status: request.body.status,
      modified_at: moment().valueOf()
    }, { where: { username: request.body.username } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (updated) {
      updated.hash = undefined
      updated.email_2fa = undefined
      updated.email_2fa_secret = undefined
      updated.ga_2fa = undefined
      updated.ga_2fa_secret = undefined
      // delete cache
      server.cacheman.del('public_profile_' + request.body.username)
      reply.ok('User successfully updated!', { success: true, data: updated })
    } else {
      reply.ok('Failed to update user!', { success: false })
    }

    await reply
  })

  server.post('/api/user/delete', {
    schema: {
      headers: authSchema.auth,
      body: schema.deleteUser
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    if (!helper.validateUsername(request.body.username)) {
      return await reply.unprocessableEntity('Username is in wrong formatted')
    }

    // delete user
    const deleted = await User.destroy({ where: { username: request.body.username } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (deleted) {
      // delete cache
      server.cacheman.del('public_profile_' + request.body.username)
      reply.ok('User successfully deleted!', { success: true })
    } else {
      reply.ok('Failed to delete user! Username not found!', { success: false })
    }

    await reply
  })

  server.post('/api/user/list', {
    schema: {
      headers: authSchema.auth,
      body: schema.listUser
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    /**
     * Assumed that user data will be very huge, so we won't using old pagination style.
     * This pagination will be like "loadmore" with last_created_at date and limit.
     */
    const query = { where: {} }
    if (request.body.last_created_at && request.body.last_created_at > 0) {
      query.where.created_at = { [Op.lt]: request.body.last_created_at }
    }

    if (request.body.search && request.body.search !== '') {
      Object.assign(query.where, {
        [Op.or]: [
          { username: { [Op.like]: '%' + request.body.search + '%' } },
          { email: { [Op.like]: '%' + request.body.search + '%' } },
          { role: { [Op.like]: '%' + request.body.search + '%' } }
        ]
      })
    }

    // Prevent limit to not more than 100
    let nlimit = 10
    if (request.body.limit && request.body.limit <= 100) {
      nlimit = request.body.limit
    }

    // user list
    const total = await User.count(query).catch(err => {
      return reply.sequelizeError(err)
    })

    const pagination = {
      totalRecord: total,
      limit: nlimit,
      loadmore: false,
      last_created_at: 0
    }

    if (total) {
      Object.assign(query, { attributes: ['id', 'username', 'fullname', 'email', 'gravatar', 'role', 'method', 'service', 'status', 'created_at', 'modified_at'] })
      Object.assign(query, { order: [['created_at', 'desc']] })
      Object.assign(query, { limit: nlimit })
      let list = await User.findAll(query)
        .catch(err => {
          return reply.sequelizeError(err)
        })

      const isLoadmore = (total > nlimit)
      pagination.loadmore = isLoadmore

      if (list) {
        list = JSON.parse(JSON.stringify(list))
        for (let i = 0; i < list.length; i++) {
          list[i].gravatar = (list[i].gravatar ? list[i].gravatar : helper.generateAvatar(list[i].email))
        }
        if (isLoadmore) {
          pagination.last_created_at = list[list.length - 1].created_at
        }
        reply.ok('Get user list success!', { success: true, pagination, data: list })
      }
    } else {
      reply.ok('Get user list success!', { success: true, pagination, data: [] })
    }

    await reply
  })

  server.post('/api/user/lastlogin/list', {
    schema: {
      headers: authSchema.auth,
      body: schema.listUserLastLogin
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    /**
     * Assumed that user data will be very huge, so we won't using old pagination style.
     * This pagination will be like "loadmore" with last_login_at date and limit.
     */
    const query = { where: {} }
    if (request.body.last_login_at && request.body.last_login_at > 0) {
      query.where.login_at = { [Op.lt]: request.body.last_login_at }
    }

    if (request.body.search && request.body.search !== '') {
      Object.assign(query.where, {
        [Op.or]: [
          { user_id: { [Op.like]: '%' + request.body.search + '%' } },
          { username: { [Op.like]: '%' + request.body.search + '%' } },
          { email: { [Op.like]: '%' + request.body.search + '%' } }
        ]
      })
    }

    // Prevent limit to not more than 100
    let nlimit = 10
    if (request.body.limit && request.body.limit <= 100) {
      nlimit = request.body.limit
    }

    // user list last login
    const total = await LastLogin.count(query).catch(err => {
      return reply.sequelizeError(err)
    })

    const pagination = {
      totalRecord: total,
      limit: nlimit,
      loadmore: false,
      last_login_at: 0
    }

    if (total) {
      Object.assign(query, { attributes: ['user_id', 'username', 'email', 'gravatar', 'login_at'] })
      Object.assign(query, { order: [['login_at', 'desc']] })
      Object.assign(query, { limit: nlimit })
      let list = await LastLogin.findAll(query)
        .catch(err => {
          return reply.sequelizeError(err)
        })

      const isLoadmore = (total > nlimit)
      pagination.loadmore = isLoadmore

      if (list) {
        list = JSON.parse(JSON.stringify(list))
        for (let i = 0; i < list.length; i++) {
          list[i].gravatar = (list[i].gravatar ? list[i].gravatar : helper.generateAvatar(list[i].email))
        }
        if (isLoadmore) {
          pagination.last_login_at = list[list.length - 1].login_at
        }
        reply.ok('Get user last login list success!', { success: true, pagination, data: list })
      }
    } else {
      reply.ok('Get user last login list success!', { success: true, pagination, data: [] })
    }

    await reply
  })

  server.get('/api/user/total/list', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const _keycache = 'total_user_list'
    let cached = await server.cacheman.get(_keycache)
    if (cached === null || cached === undefined) {
      const dlist = await User.findAll({
        attributes: ['created_at_month', [db.cast(db.fn('count', db.col('created_at_month')), 'int'), 'total']],
        where: {
          created_at_year: moment().format('YYYY')
        },
        order: [
          ['created_at', 'ASC']
        ],
        group: ['created_at', 'created_at_month']
      }).catch(err => {
        return reply.sequelizeError(err)
      })
      if (dlist) {
        const data1 = [{
          created_at_month: 'January',
          total: 0
        },
        {
          created_at_month: 'February',
          total: 0
        },
        {
          created_at_month: 'March',
          total: 0
        },
        {
          created_at_month: 'April',
          total: 0
        },
        {
          created_at_month: 'May',
          total: 0
        },
        {
          created_at_month: 'June',
          total: 0
        },
        {
          created_at_month: 'July',
          total: 0
        },
        {
          created_at_month: 'August',
          total: 0
        },
        {
          created_at_month: 'September',
          total: 0
        },
        {
          created_at_month: 'October',
          total: 0
        },
        {
          created_at_month: 'November',
          total: 0
        },
        {
          created_at_month: 'December',
          total: 0
        }]
        const nlist = []
        const result = JSON.parse(JSON.stringify(dlist))
        const nosql = new FlyJson()
        // sum total data
        const sumData = nosql.set(result).groupBy('created_at_month', ['total']).exec()
        // merge data
        const nresult = nosql.set(data1).join('new', sumData)
          .merge('created_at_month', 'created_at_month')
          .select(['created_at_month', 'total'])
          .exec()
        let lastmonth = 'January'
        if (result.length > 0) {
          lastmonth = result[result.length - 1].created_at_month
        }
        for (let i = 0; nresult.length; i++) {
          nlist.push(nresult[i])
          if (nresult[i].created_at_month === lastmonth) break
        }
        // save to cache
        await server.cacheman.set(_keycache, { success: true, data: nlist }, config.cache.ttl.total_user_list)
      } else {
        await server.cacheman.set(_keycache, { success: true, data: [] }, config.cache.ttl.total_user_list)
      }
      // refresh cached data
      cached = await server.cacheman.get(_keycache)
    }

    reply.ok('Get total registered user monthly list', cached)

    await reply
  })

  server.get('/api/user/total/month', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const _keycache = 'total_user_month'
    let cached = await server.cacheman.get(_keycache)
    if (cached === null || cached === undefined) {
      const dtotal = await User.count({
        where: {
          created_at: {
            [Op.between]: [moment().startOf('month').valueOf(), moment().endOf('month').valueOf()]
          }
        }
      }).catch(err => {
        return reply.sequelizeError(err)
      })
      if (dtotal) {
        // save to cache
        await server.cacheman.set(_keycache, { success: true, total: dtotal }, config.cache.ttl.total_user_month)
      } else {
        await server.cacheman.set(_keycache, { success: true, total: 0 }, config.cache.ttl.total_user_month)
      }
      // refresh cached data
      cached = await server.cacheman.get(_keycache)
    }

    reply.ok('Get total user of this month.', cached)

    await reply
  })

  server.get('/api/user/total/year', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const _keycache = 'total_user_year'
    let cached = await server.cacheman.get(_keycache)
    if (cached === null || cached === undefined) {
      const dtotal = await User.count({
        where: {
          created_at: {
            [Op.between]: [moment().startOf('year').valueOf(), moment().endOf('year').valueOf()]
          }
        }
      }).catch(err => {
        return reply.sequelizeError(err)
      })
      if (dtotal) {
        // save to cache
        await server.cacheman.set(_keycache, { success: true, total: dtotal }, config.cache.ttl.total_user_year)
      } else {
        await server.cacheman.set(_keycache, { success: true, total: 0 }, config.cache.ttl.total_user_year)
      }
      // refresh cached data
      cached = await server.cacheman.get(_keycache)
    }

    reply.ok('Get total user of this year.', cached)

    await reply
  })

  server.get('/api/user/total/active', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const _keycache = 'total_user_active'
    let cached = await server.cacheman.get(_keycache)
    if (cached === null || cached === undefined) {
      const dtotal = await LastLogin.count({
        where: {
          login_at: {
            [Op.gte]: moment().subtract(30, 'days').valueOf()
          }
        }
      }).catch(err => {
        return reply.sequelizeError(err)
      })
      if (dtotal) {
        // save to cache
        await server.cacheman.set(_keycache, { success: true, total: dtotal }, config.cache.ttl.total_user_active)
      } else {
        await server.cacheman.set(_keycache, { success: true, total: 0 }, config.cache.ttl.total_user_active)
      }
      // refresh cached data
      cached = await server.cacheman.get(_keycache)
    }

    reply.ok('Get total active user.', cached)

    await reply
  })

  server.get('/api/user/total/inactive', {
    schema: {
      headers: authSchema.auth
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const _keycache = 'total_user_inactive'
    let cached = await server.cacheman.get(_keycache)
    if (cached === null || cached === undefined) {
      const dtotal = await LastLogin.count({
        where: {
          login_at: {
            [Op.lte]: moment().subtract(30, 'days').valueOf()
          }
        }
      }).catch(err => {
        return reply.sequelizeError(err)
      })
      if (dtotal) {
        // save to cache
        await server.cacheman.set(_keycache, { success: true, total: dtotal }, config.cache.ttl.total_user_inactive)
      } else {
        await server.cacheman.set(_keycache, { success: true, total: 0 }, config.cache.ttl.total_user_inactive)
      }
      // refresh cached data
      cached = await server.cacheman.get(_keycache)
    }

    reply.ok('Get total inactive user.', cached)

    await reply
  })

  server.post('/api/user/data/import', {
    schema: {
      headers: authSchema.auth,
      body: schema.importData
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const momentNow = moment().valueOf()
    const timeNow = (request.body.created_at && request.body.created_at.toString().length === 13) ? request.body.created_at : momentNow
    const timeModified = (request.body.modified_at && request.body.modified_at.toString().length === 13) ? request.body.modified_at : momentNow

    const body = {
      id: (request.body.id ? request.body.id : uuidv4()),
      username: request.body.username,
      gravatar: helper.generateAvatar(request.body.email),
      fullname: request.body.name,
      email: request.body.email,
      hash: (request.body.hash_value ? request.body.hash_value : (request.body.password ? await password.generate(request.body.password) : '')),
      status: (request.body.status !== null && request.body.status !== undefined ? request.body.status : 1),
      method: 'internal',
      service: 'internal',
      role: 'member',
      created_at: timeNow,
      modified_at: timeModified,
      created_at_month: moment(timeNow).format('MMMM'),
      created_at_year: parseInt(moment(timeNow).format('YYYY'))
    }

    if (request.body.data && _isObject(request.body.data)) {
      body.data = JSON.stringify(request.body.data)
    }

    if (request.body.gravatar) {
      body.gravatar = request.body.gravatar
    }

    // check duplicate custom id
    if (request.body.id) {
      const isExistID = await User.findAll({
        where: {
          id: request.body.id
        }
      }).catch(err => {
        return reply.sequelizeError(err)
      })
      if (isExistID && isExistID.length > 0) {
        return await reply.ok('Skipped, Duplicate ID!', { success: false })
      }
    }

    const isExist = await User.findAll({
      where: {
        [Op.or]: [
          { username: request.body.username },
          { username: request.body.email }
        ]
      }
    })

    if (isExist && isExist.length === 0) {
      // creater user
      const result = User.create(body).catch(err => {
        return reply.sequelizeError(err)
      })
      if (result) {
        body.hash = undefined
        reply.ok('Create new user success!', { success: true, data: body })
      } else {
        reply.ok('Failed to create new user!', { success: false })
      }
    } else {
      reply.ok('Create new user failed! Username or email address already exists!', { success: false })
    }

    await reply
  })
}

module.exports = apiRoute
