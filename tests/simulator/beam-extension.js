// A made-up Beam extension on the real local socket (Contract 3D). It opens no browser. `calls` holds
// every command packet in the order it arrived.

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Beams } from '../../hub/beam.js';
import { beamPackets, sendBeam } from '../../hub/beam-host.js';

export async function fakeBeam() {
  const dir = await mkdtemp(join(tmpdir(), 'beam-extension-'));
  const applications = join(dir, 'Applications');
  await mkdir(join(applications, 'Google Chrome.app'), { recursive: true });
  const hub = { data: {}, identity: () => ({ id: 'owner' }), device: () => ({ name: 'Fixture Mac' }), save() {} };
  const beams = new Beams(hub, dir, { home: dir, location: applications, platform: 'darwin' });
  const calls = [];
  const tabs = new Map();
  let shown;      // undefined: each tab shows the address it was opened on
  let afterAct;
  let socket;

  const close = async () => {
    socket?.destroy();
    beams.close();
    await rm(dir, { recursive: true, force: true });
  };

  function command(message) {
    calls.push(message);
    let value = true;
    if (message.op === 'open') {
      const id = tabs.size + 1;
      tabs.set(id, message.url);
      value = { id, window: 1 };
    } else if (message.op === 'inspect') {
      const url = shown === undefined ? tabs.get(message.tab) : shown;
      value = {
        revision: randomUUID(), ...(url === null ? {} : { url }), title: 'Fixture', headings: [], pageText: [],
        controls: [{ ref: 0, role: 'button', label: 'Show results', op: 'click' },
          { ref: 1, role: 'textbox', label: 'Search', op: 'fill' }]
      };
    } else if (message.op === 'act' && afterAct) {
      shown = afterAct.address;
      afterAct = undefined;
    }
    sendBeam(socket, { type: 'result', id: message.id, status: 'ok', value });
  }

  try {
    await beams.start();
    const { code } = beams.install('chrome');
    socket = createConnection(beams.route);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the hub did not answer hello')), 2000);
      const settle = (done, value) => { clearTimeout(timer); done(value); };
      socket.on('error', error => settle(reject, error));
      beamPackets(socket, message => {
        if (message.type === 'hello') settle(resolve);
        else if (message.type === 'error') settle(reject, new Error(message.message));
        else if (message.type === 'command') command(message);
      }, () => socket.destroy());
      sendBeam(socket, { type: 'hello', profile: randomUUID(), name: 'Fixture', code });
    });
  } catch (error) {
    await close();
    throw error;
  }

  const show = (address, options = {}) => {
    if (options.afterAct) afterAct = { address };
    else shown = address;
  };
  return { beams, calls, show, close };
}
