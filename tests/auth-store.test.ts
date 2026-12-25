import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FileAuthStore } from "@/server/whatsapp/auth-store";

let root: string;
let directory: string;
let store: FileAuthStore;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "connect-whatsapp-"));
  directory = path.join(root, "session");
  store = new FileAuthStore(directory);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const account = { details: new Uint8Array([1]) };

it("só considera vinculada a sessão que o celular confirmou", async () => {
  const handle = await store.open();
  expect(handle.linked).toBe(false);
  // O código de pareamento preenche `me` antes de o celular aceitar.
  handle.state.creds.me = { id: "5511@s.whatsapp.net" };
  expect(handle.linked).toBe(false);
  handle.state.creds.account = account;
  expect(handle.linked).toBe(true);
  await handle.save();
  expect((await new FileAuthStore(directory).open()).linked).toBe(true);
});

it("não regrava credenciais nem chaves depois de apagar a sessão", async () => {
  const handle = await store.open();
  const before = handle.save();
  const cleared = store.clear();
  const late = [handle.save(), handle.state.keys.set({ "lid-mapping": { a: "b" } })];
  await Promise.all([before, cleared, ...late]);
  expect(existsSync(directory)).toBe(false);
});

it("ignora gravações de um socket substituído e aceita as do atual", async () => {
  const old = await store.open();
  const current = await store.open();
  await old.state.keys.set({ "lid-mapping": { velho: "x" } });
  await current.state.keys.set({ "lid-mapping": { novo: "x" } });
  expect(await readdir(directory)).toEqual(["lid-mapping-novo.json"]);
});

it("apaga só a própria pasta", async () => {
  await writeFile(path.join(root, "outro.txt"), "x");
  await store.open();
  await store.clear();
  expect(await readdir(root)).toEqual(["outro.txt"]);
});

// O Windows não tem permissões POSIX; lá vale a ACL da pasta do usuário.
it.skipIf(process.platform === "win32")("deixa a pasta acessível só ao dono, mesmo que já exista", async () => {
  const mode = async () => (await stat(directory)).mode & 0o777;
  await store.open();
  expect(await mode()).toBe(0o700);
  await rm(directory, { recursive: true });
  await mkdir(directory);
  await chmod(directory, 0o755);
  await store.open();
  expect(await mode()).toBe(0o700);
});
