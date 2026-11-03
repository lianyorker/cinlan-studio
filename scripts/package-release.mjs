import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const version = metadata.version
assert.match(version, /^[0-9]+[.][0-9]+[.][0-9]+$/)
const name = 'cinlan-studio-' + version
const destination = join(root, 'build', 'releases', version)
const stagingRoot = join(root, 'build', 'staging')
await mkdir(stagingRoot, { recursive: true })
await mkdir(destination, { recursive: true })
assert.ok(!(await lstat(destination)).isSymbolicLink(), 'Release destination cannot be a symlink')
// Windows may keep the directory open in Explorer; clear its contents without removing it.
for (const entry of await readdir(destination)) await rm(join(destination, entry), { recursive: true, force: true })
const staging = await mkdtemp(join(stagingRoot, 'package-' + version + '-'))
const packageRoot = join(staging, name)
const sources = ['app', 'components', 'lib', 'public', 'scripts', 'docs', 'db', 'deploy', 'package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json', 'postcss.config.mjs', 'tailwind.config.ts', 'middleware.ts', '.env.example', '.gitignore', 'LICENSE', 'README.md', 'README.zh.md', 'README.ja.md', 'README.ko.md', 'CHANGELOG.md']
const forbidden = new Set(['node_modules', '.next', '.git', '.devin', '.idea', 'build', 'data'])
const files = []
async function walk(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name
    assert.ok(!forbidden.has(entry.name), 'Forbidden release entry: ' + relative)
    assert.ok(!entry.name.startsWith('.env') || entry.name.endsWith('.example'), 'Only example environment files may be packaged: ' + relative)
    assert.ok(!entry.isSymbolicLink(), 'Symlinks must not enter a source release: ' + relative)
    if (entry.isDirectory()) await walk(join(directory, entry.name), relative)
    else files.push(relative)
  }
}
function tar(args) {
  const result = spawnSync('tar', args, { stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  assert.equal(result.status, 0, 'Archive command failed')
}
try {
  await mkdir(packageRoot)
  for (const source of sources) {
    const path = join(root, source)
    assert.ok(!(await lstat(path)).isSymbolicLink(), 'Release source cannot be a symlink: ' + source)
    await cp(path, join(packageRoot, source), { recursive: true, dereference: false })
  }
  await walk(packageRoot)
  const packageJson = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  const lock = JSON.parse(await readFile(join(packageRoot, 'package-lock.json'), 'utf8'))
  assert.equal(packageJson.version, version)
  assert.equal(lock.version, version)
  assert.equal(lock.packages[''].version, version)
  assert.ok(files.some((file) => file.startsWith('db/migrations/005_') && file.endsWith('.sql')), 'Video migration is missing from release')
  const releaseNotes = join(packageRoot, 'docs', 'releases', 'v' + version + '.md')
  await cp(releaseNotes, join(destination, 'RELEASE_NOTES.md'))
  const archives = [name + '-linux-source.tar.gz', name + '-source.zip']
  tar(['-czf', join(destination, archives[0]), '-C', staging, name])
  tar(['-a', '-cf', join(destination, archives[1]), '-C', staging, name])
  assert.equal((await readFile(join(destination, archives[1]))).readUInt32LE(0), 0x04034b50, 'A ZIP-capable tar (bsdtar) is required to create the source ZIP')
  const checksums = []
  const artifactInfo = []
  for (const archive of archives) {
    const bytes = await readFile(join(destination, archive))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    checksums.push(sha256 + '  ' + archive)
    artifactInfo.push({ name: archive, bytes: bytes.length, sha256 })
    await writeFile(join(destination, archive + '.sha256'), sha256 + '  ' + archive + String.fromCharCode(10))
  }
  await writeFile(join(destination, 'SHA256SUMS'), checksums.join(String.fromCharCode(10)) + String.fromCharCode(10))
  await writeFile(join(destination, 'release-manifest.json'), JSON.stringify({ name: metadata.name, version, format: 'source', createdAt: new Date().toISOString(), artifacts: artifactInfo, files: files.sort() }, null, 2) + String.fromCharCode(10))
  for (const [index, archive] of archives.entries()) {
    const verify = join(staging, 'verify-' + index)
    await mkdir(verify)
    tar(['-xf', join(destination, archive), '-C', verify])
    for (const file of files) {
      const expected = await readFile(join(packageRoot, file))
      const extracted = await readFile(join(verify, name, file))
      assert.ok(expected.equals(extracted), archive + ': archived file differs: ' + file)
    }
  }
  console.log('Packaged and verified ' + files.length + ' source files for v' + version)
  for (const artifact of artifactInfo) console.log(artifact.name + ' (' + artifact.bytes + ' bytes) SHA-256 ' + artifact.sha256)
  console.log('Release directory: ' + destination)
} finally {
  await rm(staging, { recursive: true, force: true })
}
