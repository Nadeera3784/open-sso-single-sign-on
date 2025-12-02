/* global describe it */
'use strict'

const assert = require('assert')
const Base64 = require('../lib/base64.js')
const base64 = new Base64()

describe('base64 function test', function () {
  it('encode', function () {
    assert.strictEqual(base64.encode('test'), 'dGVzdA==')
  })

  it('decode', function () {
    assert.strictEqual(base64.decode('dGVzdA=='), 'test')
  })

  it('decode format buffer will return buffer', function () {
    const base64 = new Base64('buffer')
    const result = base64.decode('dGVzdA==')
    assert.strictEqual(true, Buffer.isBuffer(result))
  })
})
