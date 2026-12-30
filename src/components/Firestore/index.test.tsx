/**
 * Copyright 2019 Google LLC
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

import { act, render, waitFor } from '@testing-library/react';
import { collection, doc, setDoc } from 'firebase/firestore';
import { createBrowserHistory } from 'history';
import React from 'react';
import { MemoryRouter, Route, Router } from 'react-router-dom';

import { delay, makeDeferred } from '../../test_utils';
import { isTabActive } from '../../test_utils';
import { confirm } from '../common/DialogQueue';
import { TestEmulatorConfigProvider } from '../common/EmulatorConfigProvider';
import * as emulatedApi from './FirestoreEmulatedApiProvider';
import { Firestore, FirestoreRoute } from './index';
import { renderWithFirestore } from './testing/FirestoreTestProviders';

jest.mock('../common/DialogQueue');
jest.mock('./Requests', () => () => null);

describe('FirestoreRoute', () => {
  it('renders loading when config is not ready', () => {
    const { getByText } = render(
      <TestEmulatorConfigProvider config={undefined}>
        <FirestoreRoute />
      </TestEmulatorConfigProvider>
    );
    expect(getByText('Firestore Emulator Loading...')).not.toBeNull();
  });

  it('renders error when emulators are disabled', () => {
    const { getByText } = render(
      <TestEmulatorConfigProvider config={null}>
        <FirestoreRoute />
      </TestEmulatorConfigProvider>
    );
    expect(getByText(/not running/)).not.toBeNull();
  });

  it('renders "emulator is off" when config is not present', () => {
    const { getByText } = render(
      <TestEmulatorConfigProvider
        config={{ projectId: 'example' /* no firestore */ }}
      >
        <FirestoreRoute />
      </TestEmulatorConfigProvider>
    );
    expect(getByText(/not running/)).not.toBeNull();
  });
});

describe('Firestore sub-tabs navigation', () => {
  it('selects the Data tab when /firestore/default/data', async () => {
    const { getByText } = await renderWithFirestore(async () => <Firestore />, {
      path: '/firestore/default/data',
    });

    await act(() => delay(600)); // Wait for tab indicator async DOM updates.

    expect(isTabActive(getByText('Data'))).toBe(true);
    expect(isTabActive(getByText('Requests'))).toBe(false);
  });

  it('selects the Requests tab when /firestore/default/requests', async () => {
    const { getByText } = await renderWithFirestore(async () => <Firestore />, {
      path: '/firestore/default/requests',
    });

    await act(() => delay(300)); // Wait for tab indicator async DOM updates.

    expect(isTabActive(getByText('Data'))).toBe(false);
    expect(isTabActive(getByText('Requests'))).toBe(true);
  });

  it('selects the Requests tab when /firestore/default/requests/:id', async () => {
    const { getByText } = await renderWithFirestore(async () => <Firestore />, {
      path: '/firestore/default/requests/uniqueRequestId',
    });

    await act(() => delay(300)); // Wait for tab indicator async DOM updates.

    expect(isTabActive(getByText('Data'))).toBe(false);
    expect(isTabActive(getByText('Requests'))).toBe(true);
  });

  it('Redirects to /firestore/default/data and selects the Data tab when /firestore', async () => {
    const { getByText } = await renderWithFirestore(async () => <Firestore />, {
      path: '/firestore',
    });

    // This seems pretty flaky
    await act(() => delay(600)); // Wait for tab indicator async DOM updates.
    await waitFor(() => isTabActive(getByText('Data')));
    await act(() => delay(600)); // Wait for tab indicator async DOM updates.

    expect(isTabActive(getByText('Data'))).toBe(true);
    expect(isTabActive(getByText('Requests'))).toBe(false);
  });

  describe('Show Firestore collections and documents', () => {
    it('shows the top-level collections', async () => {
      const { getAllByText, getAllByTestId, queryByText, findByTestId } =
        await renderWithFirestore(
          async (firestore) => {
            const collectionRef = collection(firestore, 'cool-coll');
            await setDoc(doc(collectionRef, 'bar'), { a: 1 });

            return <Firestore />;
          },
          { path: '/firestore/default/data' }
        );

      await findByTestId('collection-list');

      expect(queryByText(/Connecting to Firestore/)).toBeNull();
      expect(getAllByTestId('collection-list').length).toEqual(1);
      expect(getAllByText(/cool-coll/)).not.toBeNull();
    });

    it('preserves literal percent signs and encoded URLs in selected IDs', async () => {
      const collectionId = 'saved%';
      const documentId = 'https%3A%2F%2Fexample.com%2Fpage';
      const { findByText, findByTestId, getByRole } = await renderWithFirestore(
        async (firestore) => {
          const ref = doc(firestore, collectionId, documentId);
          await setDoc(ref, { title: 'Saved page' });
          return <Firestore />;
        },
        { path: '/firestore/default/data' }
      );

      await findByTestId('collection-list');
      await findByTestId('firestore-document-list-item');
      expect(await findByText(/Saved page/)).not.toBeNull();
      expect(getByRole('link', { name: collectionId })).not.toBeNull();
      expect(getByRole('link', { name: documentId })).not.toBeNull();
    });

    it('opens a bookmark with percent-encoded collection and document IDs', async () => {
      const originalUrl = window.location.href;
      const originalState = window.history.state;
      const path = '/firestore/default/data/50%25/a%253Ab';
      window.history.replaceState(null, '', path);
      try {
        const { findByText } = await renderWithFirestore(
          async (firestore) => {
            await setDoc(doc(firestore, '50%', 'a%3Ab'), {
              title: 'Encoded ID',
            });
            await setDoc(doc(firestore, '50%', 'a:b'), { title: 'Colon ID' });
            return <Firestore />;
          },
          { path }
        );
        expect(await findByText(/Encoded ID/)).not.toBeNull();
      } finally {
        window.history.replaceState(originalState, '', originalUrl);
      }
    });

    it.each(['Tea%23Mix%25/book', 'shelf/mix%2525%25'])(
      'does not select a document when history leaves a partial escape in %s',
      (path) => {
        const originalUrl = window.location.href;
        const originalState = window.history.state;
        const history = createBrowserHistory();
        const ejector = jest
          .spyOn(emulatedApi, 'useEjector')
          .mockReturnValue(jest.fn());
        try {
          history.replace(`/firestore/default/data/${path}`);
          const { getByText, queryByTestId } = render(
            <Router history={history}>
              <Firestore />
            </Router>
          );

          expect(getByText(/Invalid Firestore path/)).not.toBeNull();
          expect(queryByTestId('collection-list')).toBeNull();
        } finally {
          ejector.mockRestore();
          window.history.replaceState(originalState, '', originalUrl);
        }
      }
    );

    it('shows a collection-shell if at the root', async () => {
      const { getByTestId, findByTestId } = await renderWithFirestore(
        async () => <Firestore />,
        {
          path: '/firestore/default/data',
        }
      );

      expect(await findByTestId(/collection-shell/)).not.toBeNull();
      expect(getByTestId(/document-shell/)).not.toBeNull();
    });

    it('shows a document-shell if 1-level deep', async () => {
      const { findByTestId, queryByTestId } = await renderWithFirestore(
        async () => <Firestore />,
        {
          path: '/firestore/default/data/coll',
        }
      );

      expect(await findByTestId(/document-shell/)).not.toBeNull();
      expect(queryByTestId(/collection-shell/)).toBeNull();
    });

    it('shows no shells if 2-levels deep', async () => {
      const { queryByTestId, findByText } = await renderWithFirestore(
        async (firestore) => {
          const collectionRef = collection(firestore, 'coll');
          await setDoc(doc(collectionRef, 'doc'), { a: 1 });
          return <Firestore />;
        },
        {
          path: '/firestore/default/data/coll/doc',
        }
      );

      await findByText(/doc/);

      expect(queryByTestId(/collection-shell/)).toBeNull();
      expect(queryByTestId(/document-shell/)).toBeNull();
    });
  });

  describe('Clear all data', () => {
    it('triggers clearing all data', async () => {
      const nuke = makeDeferred<void>();
      const nukeSpy = jest.fn().mockReturnValueOnce(nuke.promise);
      jest.spyOn(emulatedApi, 'useEjector').mockReturnValue(nukeSpy);
      (confirm as jest.Mock).mockResolvedValueOnce(true);

      const { getByTestId, getByText, queryByTestId } =
        await renderWithFirestore(
          async () => (
            <MemoryRouter initialEntries={['/firestore/default/data']}>
              <Firestore />
              <Route
                path="/firestore/default/data"
                render={() => <div data-testid="ROOT"></div>}
              />
            </MemoryRouter>
          ),
          {
            path: '/firestore/default/data',
          }
        );
      act(() => getByText('Clear all data').click());
      await waitFor(() => expect(nukeSpy).toHaveBeenCalled());
      expect(getByTestId('firestore-loading')).not.toBeNull();
      await act(() => nuke.resolve());
      expect(queryByTestId('firestore-loading')).toBeNull();
      expect(getByTestId('ROOT')).not.toBeNull();
    });

    it('does not trigger clearing all data if dialog is not confirmed', async () => {
      const nukeSpy = jest.fn();
      jest.spyOn(emulatedApi, 'useEjector').mockReturnValue(nukeSpy);

      const confirmDeferred = makeDeferred<boolean>();
      (confirm as jest.Mock).mockReturnValueOnce(confirmDeferred.promise);

      const { getByText } = await renderWithFirestore(
        async () => <Firestore />,
        {
          path: '/firestore/default/data',
        }
      );
      act(() => getByText('Clear all data').click());
      // Simulate the case where user clicked on Cancel in the confirm dialog.
      await act(() => confirmDeferred.resolve(false));
      expect(nukeSpy).not.toHaveBeenCalled();
    });
  });
});
