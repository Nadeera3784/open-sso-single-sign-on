'use strict'
const assert = require('assert')
const otp = require('../lib/otp')

/* global describe it */
describe('otp function test', function () {
  it('generate random secret', async function () {
    const secret = otp.generateBase32Secret()
    assert.deepEqual(secret.length, 32)
  })

  it('generate otp', async function () {
    const secret = otp.generateBase32Secret()
    const result = otp.generate('opensso', secret)
    assert.deepEqual(result.length, 6)
  })

  it('verify generated otp is still same if using same secret', async function () {
    const secret = otp.generateBase32Secret()
    const result1 = otp.generate('opensso', secret)
    const result2 = otp.generate('opensso', secret)
    assert.deepEqual(result1, result2)
  })

  it('generated otp should be different if using same secret but different period', async function () {
    const secret = otp.generateBase32Secret()
    const result1 = otp.generate('opensso', secret, 30)
    const result2 = otp.generate('opensso', secret, 40)
    assert.notDeepEqual(result1, result2)
  })

  it('status otp', function () {
    const secret = otp.generateBase32Secret()
    const remainingSeconds1 = otp.getRemainingSeconds('opensso', secret)
    const remainingSeconds2 = otp.getRemainingSeconds('opensso', secret, 40)
    assert.deepEqual((remainingSeconds1 >= 0), true)
    assert.deepEqual((remainingSeconds2 >= 0), true)
  })

  it('otp URI', function () {
    const username = 'opensso'
    const secret = otp.generateBase32Secret()
    const uri1 = otp.getURI(username, secret)
    const totp1 = otp.generate(username, secret)
    const uri2 = otp.getURI(username, secret, 40)
    const totp2 = otp.generate(username, secret, 40)
    assert.deepEqual(totp1, otp.getTOTPFromURI(uri1).generate())
    assert.deepEqual(totp2, otp.getTOTPFromURI(uri2).generate())
  })
})
