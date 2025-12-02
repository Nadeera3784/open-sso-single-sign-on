'use strict'

const { Op } = require('sequelize')
const { LogWebhook } = require('../models/log_webhook')
const authSchema = require('../schemas/auth')
const logWebhookSchema = require('../schemas/log_webhook')

async function apiRoute (server, options) {
  server.post('/api/log/webhook/list', {
    schema: {
      headers: authSchema.auth,
      body: logWebhookSchema.logWebhookList
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])
    /**
     * Assumed that user data will be very huge, so we won't using old pagination style.
     * This pagination will be like "loadmore" with last_created_at date and limit.
     */
    const query = { where: { event_owner: decoded.unm, event_key: request.body.key } }
    if (request.body.last_created_at && request.body.last_created_at > 0) {
      query.where.created_at = { [Op.lt]: request.body.last_created_at }
    }

    if (request.body.search && request.body.search !== '') {
      Object.assign(query.where, {
        [Op.or]: [
          { event_id: { [Op.like]: '%' + request.body.search + '%' } },
          { event_type: { [Op.like]: '%' + request.body.search + '%' } },
          { event_name: { [Op.like]: '%' + request.body.search + '%' } }
        ]
      })
    }

    // Prevent limit to not more than 100
    let nlimit = 10
    if (request.body.limit && request.body.limit <= 100) {
      nlimit = request.body.limit
    }

    // log webhook list
    const total = await LogWebhook.count(query).catch(err => {
      return reply.sequelizeError(err)
    })

    const pagination = {
      totalRecord: total,
      limit: nlimit,
      loadmore: false,
      last_created_at: 0
    }

    if (total) {
      Object.assign(query, {
        attributes: [
          'event_id', 'event_key', 'event_type', 'event_name', 'event_owner', 'event_data',
          'created_at', 'created_at_month', 'created_at_year', 'endpoint', 'http_status', 'http_response'
        ]
      })
      Object.assign(query, { order: [['created_at', 'desc']] })
      Object.assign(query, { limit: nlimit })
      let list = await LogWebhook.findAll(query)
        .catch(err => {
          return reply.sequelizeError(err)
        })

      const isLoadmore = (total > nlimit)
      pagination.loadmore = isLoadmore

      if (list) {
        list = JSON.parse(JSON.stringify(list))
        if (isLoadmore) {
          pagination.last_created_at = list[list.length - 1].created_at
        }
        reply.ok('Get log webhook list success!', { success: true, pagination, data: list })
      }
    } else {
      reply.ok('Get log webhook list success!', { success: true, pagination, data: [] })
    }

    await reply
  })

  server.post('/api/log/webhook/delete', {
    schema: {
      headers: authSchema.auth,
      body: logWebhookSchema.deleteById
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])

    const done = await LogWebhook.destroy({ where: { event_owner: decoded.unm, event_id: request.body.event_id } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (done) {
      reply.ok('Delete log webhook success!', { success: true })
    } else {
      reply.ok('Failed to delete log webhook!', { success: false })
    }

    await reply
  })

  server.post('/api/log/webhook/delete/all', {
    schema: {
      headers: authSchema.auth,
      body: logWebhookSchema.deleteByKey
    },
    preHandler: server.auth([
      server.verifyToken
    ])
  }, async (request, reply) => {
    // get hash
    const decoded = server.jwt.decode(request.headers['x-token'])

    const done = await LogWebhook.destroy({ where: { event_owner: decoded.unm, event_key: request.body.event_key } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (done) {
      reply.ok('Delete log webhook success!', { success: true })
    } else {
      reply.ok('Failed to delete log webhook!', { success: false })
    }

    await reply
  })

  server.post('/api/master/log/webhook/list', {
    schema: {
      headers: authSchema.auth,
      body: logWebhookSchema.logWebhookList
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
    const query = { where: { event_key: request.body.key } }
    if (request.body.last_created_at && request.body.last_created_at > 0) {
      query.where.created_at = { [Op.lt]: request.body.last_created_at }
    }

    if (request.body.search && request.body.search !== '') {
      Object.assign(query.where, {
        [Op.or]: [
          { event_id: { [Op.like]: '%' + request.body.search + '%' } },
          { event_type: { [Op.like]: '%' + request.body.search + '%' } },
          { event_name: { [Op.like]: '%' + request.body.search + '%' } }
        ]
      })
    }

    // Prevent limit to not more than 100
    let nlimit = 10
    if (request.body.limit && request.body.limit <= 100) {
      nlimit = request.body.limit
    }

    // log webhook list
    const total = await LogWebhook.count(query).catch(err => {
      return reply.sequelizeError(err)
    })

    const pagination = {
      totalRecord: total,
      limit: nlimit,
      loadmore: false,
      last_created_at: 0
    }

    if (total) {
      Object.assign(query, {
        attributes: [
          'event_id', 'event_key', 'event_type', 'event_name', 'event_owner', 'event_data',
          'created_at', 'created_at_month', 'created_at_year', 'endpoint', 'http_status', 'http_response'
        ]
      })
      Object.assign(query, { order: [['created_at', 'desc']] })
      Object.assign(query, { limit: nlimit })
      let list = await LogWebhook.findAll(query)
        .catch(err => {
          return reply.sequelizeError(err)
        })

      const isLoadmore = (total > nlimit)
      pagination.loadmore = isLoadmore

      if (list) {
        list = JSON.parse(JSON.stringify(list))
        if (isLoadmore) {
          pagination.last_created_at = list[list.length - 1].created_at
        }
        reply.ok('Get log webhook list success!', { success: true, pagination, data: list })
      }
    } else {
      reply.ok('Get log webhook list success!', { success: true, pagination, data: [] })
    }

    await reply
  })

  server.post('/api/master/log/webhook/delete', {
    schema: {
      headers: authSchema.auth,
      body: logWebhookSchema.deleteById
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const done = await LogWebhook.destroy({ where: { event_id: request.body.event_id } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (done) {
      reply.ok('Delete log webhook success!', { success: true })
    } else {
      reply.ok('Failed to delete log webhook!', { success: false })
    }

    await reply
  })

  server.post('/api/master/log/webhook/delete/all', {
    schema: {
      headers: authSchema.auth,
      body: logWebhookSchema.deleteByKey
    },
    preHandler: server.auth([
      server.verifyToken,
      server.isRoleAdmin
    ], { relation: 'and' })
  }, async (request, reply) => {
    const done = await LogWebhook.destroy({ where: { event_key: request.body.event_key } }).catch(err => {
      return reply.sequelizeError(err)
    })

    if (done) {
      reply.ok('Delete log webhook success!', { success: true })
    } else {
      reply.ok('Failed to delete log webhook!', { success: false })
    }

    await reply
  })
}

module.exports = apiRoute
