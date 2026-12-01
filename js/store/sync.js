// Sync rules between the local copy and the Drive file. The Drive calls and
// the key/value store are passed in, so this logic runs under test with fakes.
//
// Per company we remember: { fileId, revision, dirty, lastSnapshot }.
//  revision – the Drive revision our local copy was last equal to.
//  dirty    – local changes not yet uploaded.

const ROOT = 'Zenith Accounts';
const BACKUPS = 'backups';
const fileName = (c) => `${c.name.replace(/[\\/:*?"<>|]/g, '-')}.json`;

export function createSync({ drive, meta, today }) {
  let rootId, backupsId;
  const root = async () => (rootId ||= await drive.ensureFolder(ROOT));
  const backups = async () => (backupsId ||= await drive.ensureFolder(BACKUPS, await root()));
  let attachId;
  const attachmentsFolder = async () => (attachId ||= await drive.ensureFolder('attachments', await root()));
  const key = (id) => 'sync:' + id;
  const getState = async (id) => (await meta.get(key(id))) || { fileId: null, revision: null, dirty: true, lastSnapshot: null };
  const setState = (id, s) => meta.set(key(id), s);

  // Every local change bumps a counter, so an upload can tell whether anything
  // changed while it was in flight.
  // Reads and writes of one company's sync state are queued, so two of them can never interleave.
  const queues = new Map();
  function locked(id, fn) {
    const run = (queues.get(id) || Promise.resolve()).then(fn, fn);
    queues.set(id, run.catch(() => {}));
    return run;
  }
  const markDirty = (id) => locked(id, async () => {
    const s = await getState(id);
    await setState(id, { ...s, dirty: true, seq: (s.seq || 0) + 1 });
  });
  // After an upload: clean only if no change landed since the upload was started.
  const settle = (id, started, patch) => locked(id, async () => {
    const now = await getState(id);
    await setState(id, { ...now, ...patch, dirty: (now.seq || 0) !== (started.seq || 0) });
  });

  async function locate(company, s) {
    let remote = s.fileId ? await drive.getFile(s.fileId) : null;
    if (!remote) {
      const files = await drive.listCompanyFiles(await root());
      remote = files.find((f) => f.appProperties?.companyId === company.id) || null;
    }
    return remote;
  }

  // Upload local changes. Returns { status: 'saved' | 'clean' | 'conflict', remote? }.
  // force: overwrite Drive even if it changed elsewhere (the user chose "keep mine").
  async function push(company, { force = false } = {}) {
    const s = await getState(company.id);
    const remote = await locate(company, s);
    const body = JSON.stringify(company);

    if (!remote) {
      const f = await drive.createFile(await root(), fileName(company), company.id, body);
      await settle(company.id, s, { fileId: f.id, revision: f.headRevisionId });
      return { status: 'saved' };
    }
    const changedElsewhere = remote.headRevisionId !== s.revision;
    if (changedElsewhere && !force) return { status: 'conflict', remote };
    if (!s.dirty && !changedElsewhere && !force) return { status: 'clean' };

    // Before the first save of the day, keep a copy of what Drive held.
    let lastSnapshot = s.lastSnapshot;
    if (lastSnapshot !== today()) {
      await drive.copyFile(remote.id, await backups(), `${company.name} ${today()}.json`);
      lastSnapshot = today();
    }
    const f = await drive.updateFile(remote.id, fileName(company), body);
    await settle(company.id, s, { fileId: f.id, revision: f.headRevisionId, lastSnapshot });
    return { status: 'saved' };
  }

  // Check Drive when a company is opened.
  // Returns { status: 'same' | 'updated' | 'conflict' | 'absent', company?, remote? }.
  async function pull(company, { force = false } = {}) {
    const s = await getState(company.id);
    const remote = await locate(company, s);
    if (!remote) return { status: 'absent' };
    if (remote.headRevisionId === s.revision && !force) return { status: 'same' };
    if (s.dirty && s.revision && !force) return { status: 'conflict', remote };
    if (s.dirty && !s.revision && !force) return { status: 'conflict', remote }; // same company made on two devices
    const doc = await drive.download(remote.id);
    // A change saved here while the download ran must not be thrown away: that is a conflict to decide.
    const changed = await locked(company.id, async () => {
      const now = await getState(company.id);
      if ((now.seq || 0) !== (s.seq || 0) && !force) return true;
      await setState(company.id, { ...now, fileId: remote.id, revision: remote.headRevisionId, dirty: false });
      return false;
    });
    if (changed) return { status: 'conflict', remote };
    return { status: 'updated', company: doc };
  }

  // Companies in Drive, for opening on a new device.
  async function listRemote() {
    return (await drive.listCompanyFiles(await root())).map((f) => ({
      fileId: f.id, name: f.name.replace(/\.json$/, ''), companyId: f.appProperties?.companyId, modifiedTime: f.modifiedTime,
    }));
  }

  async function fetchRemote(fileId) {
    const [doc, f] = [await drive.download(fileId), await drive.getFile(fileId)];
    await setState(doc.id, { fileId, revision: f.headRevisionId, dirty: false, lastSnapshot: null });
    return doc;
  }

  return { markDirty, push, pull, listRemote, fetchRemote, getState, attachmentsFolder };
}
