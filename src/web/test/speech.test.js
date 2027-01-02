import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {};
const { pickVoice } = await import('../src/speech.js');
delete globalThis.window;

const voice = (name, lang, more) => ({ name, lang, localService: true, default: false, ...more });
const mac = [
  voice('Yuna', 'ko-KR', { default: true }),
  voice('Albert', 'en-US'),
  voice('Bad News', 'en-US'),
  voice('Daniel', 'en-GB'),
  voice('Eddy (영어(미국))', 'en-US'),
  voice('Eddy (한국어(한국))', 'ko-KR'),
  voice('Samantha (영어(미국))', 'en-US'),
  voice('Google US English', 'en-US', { localService: false }),
];

test('기본 음성이 한국어인 Mac에서도 영어 문서는 자연스러운 음성으로 읽는다', () => {
  assert.equal(pickVoice(mac, 'en').name, 'Samantha (영어(미국))');
  assert.equal(pickVoice(mac, 'ko').name, 'Yuna');
});

test('사용자가 기본으로 정한 음성을 따르되, 장난용 음성은 다른 음성이 없을 때만 쓴다', () => {
  assert.equal(pickVoice([...mac, voice('Ava (Premium)', 'en-US', { default: true })], 'en').name, 'Ava (Premium)');
  assert.equal(pickVoice([voice('Albert', 'en-US', { default: true }), voice('Daniel', 'en-GB')], 'en').name, 'Daniel');
  assert.equal(pickVoice([voice('Albert', 'en-US')], 'en').name, 'Albert');
});

test('중국어는 지역까지 맞추고, 온라인 음성은 쓰지 않는다', () => {
  const zh = [voice('Tingting', 'zh-CN', { default: true }), voice('Meijia', 'zh-TW')];
  assert.equal(pickVoice(zh, 'zh-TW').name, 'Meijia');
  assert.equal(pickVoice([voice('Google', 'fr-FR', { localService: false })], 'fr'), null);
});
