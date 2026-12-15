/**
 * Copyright 2020 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { FirebaseApp } from 'firebase/app';
import {
  CollectionReference,
  DocumentReference,
  collection,
  connectFirestoreEmulator,
  getFirestore,
} from 'firebase/firestore';
import React, { useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import {
  FirebaseAppProvider,
  FirestoreProvider,
  useFirebaseApp,
  useFirestore,
} from 'reactfire';
import { useSWRConfig } from 'swr';

import { useEmulatedFirebaseApp } from '../../firebase';
import { useConfig, useEmulatorConfig } from '../common/EmulatorConfigProvider';
import { useFetcher, useRequest } from '../common/useRequest';
import { MissingDocument } from './models';

const FIRESTORE_OPTIONS = {};

/**
 * Provide a local-FirebaseApp with a FirestoreSDK connected to
 * the Emulator Hub.
 */
export const FirestoreEmulatedApiProvider: React.FC<
  React.PropsWithChildren<{}>
> = React.memo(({ children }) => {
  const config = useEmulatorConfig('firestore');
  const databaseId = useDatabaseId();
  const app = useEmulatedFirebaseApp(
    'firestore',
    FIRESTORE_OPTIONS,
    useCallback(
      (app: FirebaseApp) => {
        const firestore = getFirestore(app, databaseId);
        connectFirestoreEmulator(firestore, config.host, config.port, {
          mockUserToken: 'owner',
        });
      },
      [config, databaseId]
    )
  );
  if (!app) {
    return null;
  }
  return (
    <FirebaseAppProvider firebaseApp={app}>
      <FirestoreComponent>{children}</FirestoreComponent>
    </FirebaseAppProvider>
  );
});

const FirestoreComponent: React.FC<React.PropsWithChildren<unknown>> = ({
  children,
}) => {
  const app = useFirebaseApp();

  const firestore = getFirestore(app, useDatabaseId());
  return <FirestoreProvider sdk={firestore}>{children}</FirestoreProvider>;
};

function useFirestoreRestApi() {
  const config = useEmulatorConfig('firestore');
  const { projectId } = useConfig();

  return {
    baseUrl: `//${
      config.hostAndPort
    }/v1/projects/${projectId}/databases/${useDatabaseId()}`,
    baseEmulatorUrl: `//${
      config.hostAndPort
    }/emulator/v1/projects/${projectId}/databases/${useDatabaseId()}`,
  };
}

export function useDatabaseId(): string {
  var databaseId = useLocation().pathname.split('/')[2];
  if (databaseId === 'default') {
    databaseId = '(default)';
  }
  return databaseId;
}

export function useDatabaseIdForUrl(): string {
  return useLocation().pathname.split('/')[2];
}

function getRootCollectionsUrl(baseUrl: string): string {
  return `${baseUrl}/documents:listCollectionIds`;
}

function getSubCollectionsUrl(
  baseUrl: string,
  docRef: DocumentReference
): string {
  return `${baseUrl}/documents/${encodePath(docRef.path)}:listCollectionIds`;
}

function getMissingDocumentsUrl(
  baseUrl: string,
  collectionRef: CollectionReference
): string {
  return `${baseUrl}/documents/${encodePath(
    collectionRef.path
  )}?mask.fieldPaths=_none_&pageSize=300&showMissing=true`;
}

export function useRootCollections() {
  const { baseUrl } = useFirestoreRestApi();
  const firestore = useFirestore();
  const url = getRootCollectionsUrl(baseUrl);

  const { data } = useRequest<{ collectionIds: string[] }>(
    url,
    {
      method: 'POST',
    },
    {
      refreshInterval: 10_000,
    }
  );

  const collectionIds = data?.collectionIds || [];
  return collectionIds.map((id) => collection(firestore, id));
}

export function useSubCollections(docRef: DocumentReference) {
  const { baseUrl } = useFirestoreRestApi();
  const url = getSubCollectionsUrl(baseUrl, docRef);

  const { data } = useRequest<{ collectionIds: string[] }>(
    url,
    {
      method: 'POST',
    },
    {
      refreshInterval: 10_000,
    }
  );
  const collectionIds = data?.collectionIds || [];
  return collectionIds.map((id) => collection(docRef, id));
}

const DOCUMENT_PATH_RE =
  /projects\/(?<project>.*)\/databases\/(?<database>.*)\/documents\/(?<path>.*)/;

export function useMissingDocuments(
  collection: CollectionReference
): MissingDocument[] {
  const { baseUrl } = useFirestoreRestApi();
  const url = getMissingDocumentsUrl(baseUrl, collection);

  const { data } = useRequest<{
    documents: { name: string; createTime?: string }[];
  }>(
    url,
    {
      method: 'GET',
    },
    {
      refreshInterval: 10_000,
    }
  );

  return (
    data?.documents
      ?.filter((d) => !d.createTime)
      .map((d) => {
        const match = DOCUMENT_PATH_RE.exec(d.name);
        if (!match) {
          throw new Error(
            `Document path "${d.name}" returned by API does not match regex.`
          );
        }
        const [, , , path] = match;
        return { path };
      }) || []
  );
}

/**
 * Returns a callback that immediately revalidates the collection list
 * (root collections when `docRef` is omitted, or subcollections of `docRef`)
 * along with any ancestor collection and missing-document caches that may be
 * affected.
 */
export function useRevalidateCollections() {
  const { baseUrl } = useFirestoreRestApi();
  const { mutate } = useSWRConfig();

  return useCallback(
    async (docRef?: DocumentReference) => {
      const urls = new Set<string>([
        docRef
          ? getSubCollectionsUrl(baseUrl, docRef)
          : getRootCollectionsUrl(baseUrl),
      ]);

      let ancestorDoc = docRef;
      while (ancestorDoc) {
        const parentCollection = ancestorDoc.parent;
        urls.add(getMissingDocumentsUrl(baseUrl, parentCollection));
        urls.add(
          parentCollection.parent
            ? getSubCollectionsUrl(baseUrl, parentCollection.parent)
            : getRootCollectionsUrl(baseUrl)
        );
        ancestorDoc = parentCollection.parent ?? undefined;
      }

      await Promise.all(Array.from(urls, (url) => mutate(url)));
    },
    [baseUrl, mutate]
  );
}

/**
 * Returns a callback that immediately revalidates a collection's missing
 * documents and its parent collection list (plus ancestors).
 */
export function useRevalidateCollection() {
  const { baseUrl } = useFirestoreRestApi();
  const { mutate } = useSWRConfig();
  const revalidateCollections = useRevalidateCollections();

  return useCallback(
    async (collectionRef: CollectionReference) => {
      await Promise.all([
        mutate(getMissingDocumentsUrl(baseUrl, collectionRef)),
        revalidateCollections(collectionRef.parent ?? undefined),
      ]);
    },
    [baseUrl, mutate, revalidateCollections]
  );
}

export function useEjector() {
  const { baseUrl, baseEmulatorUrl } = useFirestoreRestApi();
  const { cache, mutate } = useSWRConfig();
  const url = `${baseEmulatorUrl}/documents`;

  const fetcher = useFetcher({
    method: 'DELETE',
  });

  return async () => {
    const res = await fetcher(url);
    if (cache instanceof Map) {
      const prefix = `${baseUrl}/documents`;
      const keys = Array.from(cache.keys()).filter(
        (key): key is string =>
          typeof key === 'string' && key.startsWith(prefix)
      );
      await Promise.all(
        keys.map((key) => mutate(key, undefined, { revalidate: true }))
      );
    }
    return res;
  };
}

export function useRecursiveDelete() {
  const { baseUrl, baseEmulatorUrl } = useFirestoreRestApi();
  const { cache, mutate } = useSWRConfig();
  const revalidateCollections = useRevalidateCollections();
  const fetcher = useFetcher({
    method: 'DELETE',
  });

  return async (ref: CollectionReference | DocumentReference) => {
    const encodedPath = encodePath(ref.path);
    const url = `${baseEmulatorUrl}/documents/${encodedPath}`;
    const res = await fetcher(url);

    const urls = new Set<string>();
    const pathPrefix = `${baseUrl}/documents/${encodedPath}`;
    if (cache instanceof Map) {
      for (const key of cache.keys()) {
        if (
          typeof key === 'string' &&
          (key === `${pathPrefix}:listCollectionIds` ||
            key.startsWith(`${pathPrefix}?`) ||
            key.startsWith(`${pathPrefix}/`))
        ) {
          urls.add(key);
        }
      }
    }

    if (ref.type === 'document') {
      urls.add(getSubCollectionsUrl(baseUrl, ref));
      urls.add(getMissingDocumentsUrl(baseUrl, ref.parent));
    }

    const parentDocRef =
      ref.type === 'collection'
        ? ref.parent ?? undefined
        : ref.parent.parent ?? undefined;

    await Promise.all([
      revalidateCollections(parentDocRef),
      ...Array.from(urls, (key) => mutate(key)),
    ]);

    return res;
  };
}

function encodePath(path: string): string {
  return path
    .split('/')
    .map((uri) => encodeURIComponent(uri))
    .join('/');
}
