import { isIPv4 } from 'node:net';

export function readCubeHosts(value = process.env.MAX_MANAGER_CUBES) {
  const hosts = (value ?? '').split(',').map(host => host.trim());
  if (!hosts.every(isIPv4)) {
    throw new Error('MAX_MANAGER_CUBES muss eine oder mehrere durch Kommas getrennte IPv4-Adressen enthalten.');
  }
  if (new Set(hosts).size !== hosts.length) throw new Error('MAX_MANAGER_CUBES enthält doppelte Adressen.');
  return hosts;
}
