'use strict'

const { db, Sequelize } = require('../lib/connection')

const LogWebhook = db.define('log_webhook', {
  event_id: {
    type: Sequelize.STRING,
    primaryKey: true
  },
  event_key: {
    type: Sequelize.STRING
  },
  event_type: {
    type: Sequelize.STRING
  },
  event_name: {
    type: Sequelize.STRING
  },
  event_owner: {
    type: Sequelize.STRING
  },
  event_data: {
    type: Sequelize.STRING
  },
  created_at: {
    type: Sequelize.BIGINT,
    get () {
      const value = this.getDataValue('created_at')
      return value === null ? null : parseInt(value)
    }
  },
  created_at_month: {
    type: Sequelize.STRING
  },
  created_at_year: {
    type: Sequelize.BIGINT
  },
  endpoint: {
    type: Sequelize.STRING
  },
  http_status: {
    type: Sequelize.BIGINT
  },
  http_response: {
    type: Sequelize.STRING
  }
}, {
  timestamps: false
})

module.exports = {
  LogWebhook,
  db
}
