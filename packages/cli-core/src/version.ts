/** How a version is shown, the same as in the admin's account menu: a release as its tag (v1.2.3), an edge build as edge-<sha> */
export function appVersion(version: string): string {
  const edge = /^0\.0\.0-edge\.(.+)$/.exec(version)
  if (edge) return `edge-${edge[1]}`
  return /^\d+\.\d+\.\d+$/.test(version) ? `v${version}` : version
}
