/**
 * An Optimystic node that stores blocks and takes part in agreeing on writes, and the diaries it
 * reads and appends to, for `scripts/agreement-bench.ts`. Nothing in vt runs on it: vt's own nodes
 * (`libp2p-courier.ts`) are clients.
 *
 * @module
 */

import { Diary, type ITransactor } from '@optimystic/db-core';
import { createLibp2pNode, createNodeNetworkTransactor } from '@optimystic/db-p2p';

export type ServingNode = Awaited<ReturnType<typeof createLibp2pNode>>;
type TransactorInit = Parameters<typeof createNodeNetworkTransactor>[0];

export interface ServingOptions {
  readonly network: string;
  readonly bootstrap: readonly string[];
  /** The only address this node tells its peers. */
  readonly announce: string;
  /** How many nodes hold each block. */
  readonly cohort: number;
  /** The link's round trip in ms, from which Optimystic derives its deadlines; 0 declares none. */
  readonly roundTripMs: number;
}

/** Starts a serving node on loopback. */
export const servingNode = (o: ServingOptions): Promise<ServingNode> =>
  createLibp2pNode({
    networkName: o.network,
    bootstrapNodes: o.bootstrap,
    listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
    announceAddrs: [o.announce],
    clusterSize: o.cohort,
    clusterPolicy: { assumedClusterSize: o.cohort },
    fretProfile: 'core',
    ...(o.roundTripMs > 0 ? { linkRoundTripMs: o.roundTripMs } : {}),
  } as unknown as Parameters<typeof createLibp2pNode>[0]);

/** Where the node really listens, whatever it announces. */
export const listensAt = (node: ServingNode): string =>
  String(
    (
      node as unknown as {
        readonly components: { readonly transportManager: { getAddrs(): unknown[] } };
      }
    ).components.transportManager.getAddrs()[0],
  );

function transactor(node: ServingNode, network: string): ITransactor {
  const n = node as unknown as TransactorInit & {
    readonly hlcClock: unknown;
    readonly blockChangeNotifier: unknown;
  };
  return createNodeNetworkTransactor({
    peerId: n.peerId,
    keyNetwork: n.keyNetwork,
    coordinatedRepo: n.coordinatedRepo,
    storageRepo: n.storageRepo,
    protocolPrefix: `/optimystic/${network}`,
    linkDeadlines: n.linkDeadlines,
    localChangeNotifier: n.blockChangeNotifier,
    clock: n.hlcClock,
  } as TransactorInit) as ITransactor;
}

/** Opens the diary `id` over this node, or starts it. */
export const openDiary = <T>(node: ServingNode, network: string, id: string): Promise<Diary<T>> =>
  Diary.createOrOpen<T>(transactor(node, network), id);

/** Every entry of the diary `id`, read afresh through this node; none if there is no such diary. */
export async function readDiary<T>(node: ServingNode, network: string, id: string): Promise<T[]> {
  const d = await Diary.open<T>(transactor(node, network), id);
  const all: T[] = [];
  if (d) for await (const entry of d.select()) all.push(entry);
  return all;
}
