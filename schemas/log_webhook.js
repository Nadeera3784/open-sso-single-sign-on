'use strict'

const logWebhookList = {
  type: 'object',
  properties: {
    key: { type: 'string' },
    search: { type: 'string' },
    last_created_at: { type: 'integer' },
    limit: { type: 'integer' }
  },
  required: ['key']
}

const deleteById = {
  type: 'object',
  properties: {
    event_id: { type: 'string' }
  },
  required: ['event_id']
}

const deleteByKey = {
  type: 'object',
  properties: {
    event_key: { type: 'string' }
  },
  required: ['event_key']
}

module.exports = {
  logWebhookList,
  deleteById,
  deleteByKey
}
