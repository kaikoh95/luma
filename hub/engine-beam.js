// The Beam task of Contract 3D: a thin performer around Beam as it is today. It imports nothing of Luma:
// beams and surfaces are handed in. It opens a new tab only, and nothing is used on a surface of Luma.

export function createBeamTask({ beams, surfaces, newChat }) {
  function ready(command) {
    if (command.action !== 'beam.act') return 'unsupported';
    if (!surfaces.address(command.input.address).ok) return 'unsupported';
    // A tab that is already open, and its binding to an address, are step 5.
    return command.target.id === 'new' ? null : 'unsupported';
  }

  // What a look at the tab says about going on: null, or the outcome that ends the task.
  const judge = view => view.private ? 'stopped' : surfaces.address(view.url).ok ? null : 'failed';

  async function perform(command, { may }) {
    let sent = false;
    const answer = outcome => ({ outcome, proof: sent ? 'dispatched' : null, revision: null, evidence: null, data: [] });
    if (ready(command)) return answer('failed');
    const { address, steps } = command.input;
    let tab;
    try {
      tab = await beams.open({ chat: newChat(), url: address, agent: 'Luma', run: command.run, controller: 'agent' });
    } catch {
      return answer('failed');
    }
    const taken = () => tab.private || tab.controller !== 'agent';
    if (taken()) return answer('stopped');

    for (const step of steps) {
      if (!may().ok) return answer('stopped');
      let view;
      try {
        view = await beams.action(tab, tab.chat, { op: 'inspect' });
      } catch {
        return answer(taken() ? 'stopped' : 'failed');
      }
      const unfit = judge(view);
      if (unfit) return answer(unfit);
      const found = view.controls.filter(one => one.role === step.role && one.label === step.name && one.op === step.op);
      if (found.length !== 1) return answer('failed');

      let refused = null;
      let passed = false;
      // Beam calls this when its queue reaches the input, with nothing awaited before the packet.
      const check = () => {
        if (!surfaces.address(view.url).ok) refused = 'failed';
        else if (!may().ok) refused = 'stopped';
        if (refused) throw new Error('the input is refused');
        passed = true;
      };
      let after;
      try {
        after = await beams.action(tab, tab.chat,
          { op: step.op, ref: found[0].ref, revision: view.revision, value: step.text, check });
      } catch (error) {
        // After a yes the packet may have arrived, so the answer is not known and nothing is sent again.
        if (passed) throw error;
        return answer(refused ?? (taken() ? 'stopped' : 'failed'));
      }
      sent = true;
      // Beam looked again by itself after the input.
      const changed = judge(after);
      if (changed) return answer(changed);
    }
    return answer('done');
  }

  return Object.freeze({ ready, perform });
}
