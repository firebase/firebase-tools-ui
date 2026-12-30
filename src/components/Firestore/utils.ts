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

import {
  Bytes,
  DocumentReference,
  GeoPoint,
  Timestamp,
} from 'firebase/firestore';
import produce from 'immer';
import get from 'lodash.get';

import {
  FieldType,
  FirestoreAny,
  FirestoreArray,
  FirestoreMap,
  FirestorePrimitive,
} from './models';

/** Firestore supported numbers */
export const NUMBER_REGEX = /^-?([\d]*\.?\d+|Infinity|NaN)$/;

// history v4 runs decodeURI when creating locations, so %25 can become a
// literal percent before we read a route parameter. Firestore IDs cannot
// contain '/', and decodeURI leaves %2F intact, even across redirects.
// Keep this escape local to UI routes. REST paths use normal URI encoding.
export function encodeFirestoreId(id: string): string {
  return encodeURIComponent(id).replace(/%25/g, '%2F');
}

// Falling back to a partially encoded string could select a different ID.
export function tryDecodeUri(
  value: string,
  decode: (value: string) => string
): string | null {
  try {
    return decode(value);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

export function decodeFirestoreId(segment: string): string | null {
  return tryDecodeUri(segment.replace(/%2F/gi, '%25'), decodeURIComponent);
}

export function encodeFirestorePath(path: string): string {
  return path.split('/').map(encodeFirestoreId).join('/');
}

export function getParentPath(path: string[]) {
  return path.slice(0, path.length - 1);
}

export function lastFieldName(path: string[]): string {
  if (!path.length)
    throw new Error(`${path} is empty and has no _last_ field name`);
  return path[path.length - 1];
}

export function getFieldType(value: FirestoreAny): FieldType {
  if (value === null) {
    return FieldType.NULL;
  }

  if (value instanceof Timestamp) {
    return FieldType.TIMESTAMP;
  }

  if (value instanceof Array) {
    return FieldType.ARRAY;
  }

  if (value instanceof DocumentReference) {
    return FieldType.REFERENCE;
  }

  if (value instanceof GeoPoint) {
    return FieldType.GEOPOINT;
  }

  if (value instanceof Bytes) {
    return FieldType.BLOB;
  }

  if (typeof value === 'object') {
    return FieldType.MAP;
  }

  return typeof value as FieldType;
}

export function isBoolean(value: FirestoreAny): value is boolean {
  return typeof value === 'boolean';
}

export function isReference(value: FirestoreAny): value is DocumentReference {
  return value instanceof DocumentReference;
}

export function isTimestamp(value: FirestoreAny): value is Timestamp {
  return value instanceof Timestamp;
}

export function isString(value: FirestoreAny): value is string {
  return typeof value === 'string';
}

export function isNumber(value: FirestoreAny): value is number {
  return typeof value === 'number';
}

export function isGeoPoint(value: FirestoreAny): value is GeoPoint {
  return value instanceof GeoPoint;
}

export function isMap(value: any): value is FirestoreMap {
  return getFieldType(value) === FieldType.MAP;
}

export function isArray(value: any): value is FirestoreArray {
  return getFieldType(value) === FieldType.ARRAY;
}

export function isPrimitive(value: any): value is FirestorePrimitive {
  return !isMap(value) && !isArray(value);
}

/*
  Return a copy of base with the field (specified by path) updated to value.
  This function also works with array elements. base is never modified.
*/
export const withFieldSet = produce((draft, path: string[], value: any) => {
  const parent = get(draft, getParentPath(path)) || draft;
  if (isMap(parent)) {
    parent[lastFieldName(path)] = value;
  } else if (isArray(parent)) {
    parent[Number(lastFieldName(path))] = value;
  } else {
    return value;
  }
});

/*
  Return a copy of base with the field (specified by path) deleted.
  This function also works with removing array elements. base is never modified.
*/
export const withFieldRemoved = produce((draft, path: string[]) => {
  const parent = get(draft, getParentPath(path)) || draft;
  if (isMap(parent)) {
    delete parent[lastFieldName(path)];
  } else if (isArray(parent)) {
    parent.splice(Number(lastFieldName(path)), 1);
  }
});

// Give a brief text summary of the data.
// Note: maxLen is soft (at least for now). End result may still be longer.
export function summarize(data: FirestoreAny, maxLen: number): string {
  switch (getFieldType(data)) {
    case FieldType.ARRAY:
      return summarizeArray(data as FirestoreAny[], maxLen, summarize);
    case FieldType.MAP:
      return summarizeMap(
        data as Record<string, FirestoreAny>,
        maxLen,
        summarize
      );
    case FieldType.BLOB:
      const base64 = (data as Bytes).toBase64();
      if (base64.length < maxLen) return base64;
      else return base64.slice(0, maxLen) + '...';
    case FieldType.BOOLEAN:
      return (data as boolean).toString();
    case FieldType.GEOPOINT:
      const value = data as GeoPoint;
      return summarizeLatLng(value.latitude, value.longitude);
    case FieldType.NULL:
      return 'null';
    case FieldType.NUMBER:
      return (data as number).toString();
    case FieldType.REFERENCE:
      return (data as DocumentReference).path;
    case FieldType.STRING:
      return `"${data as string}"`;
    case FieldType.TIMESTAMP:
      return summarizeDate((data as Timestamp).toDate(), maxLen);
    case FieldType.JSON:
      throw new Error('JSON field type is input only');
  }
}

export function summarizeDate(date: Date, maxLen: number): string {
  // TODO: Better date time formatting.
  // Note: Not using toLocaleString() since it does not stringify timezone.
  return date.toString();
}

export function summarizeArray<E = FirestoreAny>(
  array: E[],
  maxLen: number,
  summarizeElement: (element: E, maxLen: number) => string
): string {
  let output = '[';
  for (const element of array) {
    if (output.length > 1) output += ', ';
    if (output.length > maxLen) {
      output += '...';
      break;
    }
    output += summarizeElement(element, maxLen - output.length);
  }
  output += ']';
  return output;
}

export function summarizeMap<V = FirestoreAny>(
  map: Record<string, V>,
  maxLen: number,
  summarizeValue: (value: V, maxLen: number) => string
): string {
  let output = '{';
  for (const [key, value] of Object.entries(map).sort((a, b) =>
    compareFirestoreKeys(a[0], b[0])
  )) {
    if (output.length > 1) output += ', ';
    if (output.length > maxLen) {
      output += '...';
      break;
    }
    output += `${key}: ${summarizeValue(value, maxLen - output.length)}`;
  }
  output += '}';
  return output;
}

export function summarizeLatLng(latitude: number, longitude: number) {
  return `[${latStr(latitude)}, ${longStr(longitude)}]`;
}

function latStr(lat: number): string {
  return `${Math.abs(lat)}° ${lat >= 0 ? 'N' : 'S'}`;
}

function longStr(long: number): string {
  return `${Math.abs(long)}° ${long >= 0 ? 'E' : 'W'}`;
}

export function compareFirestoreKeys(fieldA: string, fieldB: string): number {
  // TODO: Use UTF-8 encoded byte order instead of localCompare to match Firestore production behavior https://firebase.google.com/docs/firestore/manage-data/data-types
  return fieldA.localeCompare(fieldB);
}
