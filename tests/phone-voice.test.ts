import { beforeEach, describe, expect, it, vi } from 'vitest';

// An in-memory file system: path → size.
const files = new Map<string, number>();
const dirs = new Set<string>();
const join = (parts: unknown[]) =>
  parts
    .map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri))
    .join('/')
    .replace(/\/+/g, '/')
    .replace('file:/', 'file:///');

vi.mock('expo-file-system', () => {
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.split('/').pop()!;
    }
    get exists() {
      return files.has(this.uri);
    }
    get size() {
      return files.get(this.uri) ?? 0;
    }
    delete() {
      files.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.split('/').pop()!;
    }
    get exists() {
      return dirs.has(this.uri);
    }
    create() {
      dirs.add(this.uri);
    }
    list() {
      const inside = (p: string) => p.startsWith(`${this.uri}/`) && !p.slice(this.uri.length + 1).includes('/');
      return [...[...files.keys()].filter(inside).map((p) => new File(p)), ...[...dirs].filter(inside).map((p) => new Directory(p))];
    }
    delete() {
      for (const k of [...files.keys()]) if (k.startsWith(`${this.uri}/`)) files.delete(k);
      for (const k of [...dirs]) if (k === this.uri || k.startsWith(`${this.uri}/`)) dirs.delete(k);
    }
  }
  class DownloadTask {
    constructor(
      public url: string,
      public to: File,
      public opts: { onProgress?: (p: { bytesWritten: number }) => void },
    ) {}
    async downloadAsync() {
      const size = download.size(this.url);
      this.opts.onProgress?.({ bytesWritten: size });
      files.set(this.to.uri, size);
      download.urls.push(this.url);
      return { uri: this.to.uri };
    }
    release() {}
    cancel() {}
  }
  return { File, Directory, DownloadTask, Paths: { document: { uri: 'file:///doc' }, get availableDiskSpace() { return download.space; } } };
});

const download = { space: 1e10, urls: [] as string[], size: (_url: string) => 0, md5: (_uri: string) => '' };
vi.mock('expo-file-system/legacy', () => ({ getInfoAsync: async (uri: string) => ({ exists: true, md5: download.md5(uri) }) }));

const native = {
  available: true,
  isAvailable: () => native.available,
  transcribe: vi.fn(),
  gunzip: vi.fn(),
  release: vi.fn(async () => undefined),
};
vi.mock('expo', () => ({ requireOptionalNativeModule: () => native }));

const prefs = { phoneVoice: true as boolean | undefined };
vi.mock('@/lib/preferences', () => ({ getPreferences: () => prefs }));
vi.mock('@/lib/trace', () => ({ trace: () => undefined }));

const voice = await import('@/lib/phone-voice');
const { PHONE_VOICE_FILES: F } = voice;
const DIR = 'file:///doc/voice/c2e03f2';
const byGz = (url: string) => Object.values(F).find((f) => url.endsWith(`/${f.gz}`))!;

function installPack() {
  dirs.add('file:///doc/voice');
  dirs.add(DIR);
  for (const f of Object.values(F)) files.set(`${DIR}/${f.name}`, f.unpacked);
}

beforeEach(async () => {
  files.clear();
  dirs.clear();
  native.available = true;
  native.transcribe.mockReset();
  native.gunzip.mockReset();
  prefs.phoneVoice = true;
  download.space = 1e10;
  download.urls = [];
  download.size = (url) => byGz(url).bytes;
  download.md5 = (uri) => Object.values(F).find((f) => uri.endsWith(`/${f.gz}.part`))!.md5;
  native.gunzip.mockImplementation(async (from: string, to: string) => {
    const spec = Object.values(F).find((f) => from.endsWith(`/${f.gz}.part`))!;
    files.set(to, spec.unpacked);
    return spec.unpacked;
  });
  await voice.removePhoneVoice();
});

describe('when voice is written out on the phone', () => {
  it('only once turned on, built in, and every file of the pack is here at its exact size', () => {
    expect(voice.phoneVoiceReady()).toBe(false);
    installPack();
    expect(voice.phoneVoiceReady()).toBe(true);
    prefs.phoneVoice = false;
    expect(voice.phoneVoiceReady()).toBe(false);
    prefs.phoneVoice = true;
    native.available = false;
    expect(voice.phoneVoiceReady()).toBe(false);
    native.available = true;
    files.set(`${DIR}/${F.english.name}`, F.english.unpacked - 1);
    expect(voice.phoneVoiceReady()).toBe(false);
  });
});

describe('the speech pack download', () => {
  it('fetches every file from the pinned commit, checks it, unpacks it, and is then ready', async () => {
    await voice.downloadPhoneVoice();
    expect(voice.getPhoneVoiceState()).toEqual({ kind: 'ready' });
    expect(download.urls).toHaveLength(4);
    for (const url of download.urls) expect(url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/dkaraush\/tinyasr\/c2e03f26442ab2e4b9e14c3919a85eede2f86d84\/models\//);
    // The .gz files are gone; the unpacked ones are what's kept.
    expect([...files.keys()].filter((k) => k.endsWith('.part'))).toEqual([]);
    expect(voice.phoneVoiceReady()).toBe(true);
  });

  it('keeps nothing that arrived damaged', async () => {
    download.md5 = () => 'nope';
    await voice.downloadPhoneVoice();
    expect(voice.getPhoneVoiceState()).toMatchObject({ kind: 'failed', message: expect.stringMatching(/damaged/) });
    expect(native.gunzip).not.toHaveBeenCalled();
    expect(voice.phoneVoiceReady()).toBe(false);
  });

  it('keeps nothing that arrived the wrong size', async () => {
    download.size = (url) => byGz(url).bytes - 10;
    await voice.downloadPhoneVoice();
    expect(voice.getPhoneVoiceState()).toMatchObject({ kind: 'failed', message: expect.stringMatching(/wrong size/) });
  });

  it("says how much room it needs when the phone hasn't got it", async () => {
    download.space = 50e6;
    await voice.downloadPhoneVoice();
    expect(voice.getPhoneVoiceState()).toMatchObject({ kind: 'failed', message: expect.stringMatching(/MB free/) });
    expect(download.urls).toEqual([]);
  });

  it('a second try fetches only what is still missing', async () => {
    let calls = 0;
    native.gunzip.mockImplementation(async (from: string, to: string) => {
      const spec = Object.values(F).find((f) => from.endsWith(`/${f.gz}.part`))!;
      if (++calls === 2) throw new Error('disk full');
      files.set(to, spec.unpacked);
      return spec.unpacked;
    });
    await voice.downloadPhoneVoice();
    expect(voice.getPhoneVoiceState()).toMatchObject({ kind: 'failed' });
    download.urls = [];
    await voice.downloadPhoneVoice();
    expect(voice.getPhoneVoiceState()).toEqual({ kind: 'ready' });
    expect(download.urls).toHaveLength(3);
  });

  it('remove deletes the pack', async () => {
    installPack();
    await voice.removePhoneVoice();
    expect(files.size).toBe(0);
    expect(voice.phoneVoiceReady()).toBe(false);
  });
});

describe('writing a recording out', () => {
  it('gives the native side the pack, Bangla first, English only when the language model is sure', async () => {
    installPack();
    native.transcribe.mockResolvedValue({ text: 'আজকে  অফিসে meeting আছে ,  তারপর call ।', language: 'bn', confidence: 0.4, seconds: 3, ms: 200 });
    const out = await voice.writeOutOnPhone('file:///doc/recordings/1.m4a');
    expect(native.transcribe).toHaveBeenCalledWith('file:///doc/recordings/1.m4a', {
      main: `${DIR}/bn.tzf`,
      mainLanguage: 'bn',
      english: `${DIR}/en.tzf`,
      vad: `${DIR}/vad.onnx`,
      lid: `${DIR}/lid.bin`,
      englishAbove: 0.7,
    });
    expect(out.text).toBe('আজকে অফিসে meeting আছে, তারপর call।');
  });

  it('passes on what went wrong', async () => {
    native.transcribe.mockRejectedValue(new Error("the recording has no sound in it"));
    await expect(voice.writeOutOnPhone('file:///x.m4a')).rejects.toThrow(/no sound/);
  });
});
