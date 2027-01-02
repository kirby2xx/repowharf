import assert from 'node:assert/strict'
const { newer, versionIn, stampedVersion } = await import('../src/shared/version.ts')
assert.equal(newer('2.1.0', '2.0.9'), true); assert.equal(newer('2.1', '2.1.0.0'), false); assert.equal(newer('v1.10.0', '1.9.9'), true); assert.equal(newer('1.18.0', '1.23.0'), false)
assert.equal(versionIn('Vault Player 1.19.0'), '1.19.0'); assert.equal(versionIn('Tandem'), null); assert.equal(versionIn('v2.0.0'), '2.0.0')
const b = Buffer.alloc(64); Buffer.from([0xbd, 4, 0xef, 0xfe]).copy(b, 9); b.writeUInt16LE(23, 17); b.writeUInt16LE(1, 19); assert.equal(stampedVersion(b), '1.23.0'); assert.equal(stampedVersion(Buffer.alloc(40)), null)
console.log('version: ok')
