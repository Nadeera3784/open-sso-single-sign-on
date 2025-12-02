'use strict'

class Base64 {
  /**
   * Constructor
   * @param {string} outputFormat       [optional] you can set ascii|buffer
   */
  constructor (outputFormat = 'ascii') {
    this.outputFormat = outputFormat
  }

  /**
   * Encode to base64
   * @param {*} data      this could be string or any
   * @return {string}
   */
  encode (data) {
    return Buffer.from(data).toString('base64')
  }

  /**
   * Decode from base64
   * @param {string} data      this the encoded base64 string
   * @return {mixed}
   */
  decode (data) {
    const buffer = Buffer.from(data, 'base64')
    if (this.outputFormat === 'buffer') return buffer
    return buffer.toString(this.outputFormat)
  }
}

module.exports = Base64
