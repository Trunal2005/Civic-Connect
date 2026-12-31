import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore'
import { db } from './services'

const ASSET_TYPE_TO_CATEGORY = {
  Streetlight: 'Streetlight Issues',
  'Water Valve': 'Water Leakage',
  'Storm Drain': 'Water Leakage',
  'Public Bin': 'Garbage & Sanitation',
  'Road Segment': 'Potholes & Road Damage',
  'Traffic Signal': 'Traffic Issues',
}

export function inferCategoryForAssetType(assetType = '') {
  return ASSET_TYPE_TO_CATEGORY[assetType] || 'Other'
}

export async function registerQrAsset(
  {
    assetCode,
    assetType = 'Streetlight',
    wardId = 'WARD-01',
    department = 'Electricity',
    category = null,
    latitude = null,
    longitude = null,
    address = '',
    actorUid = null,
  },
  customDb = db
) {
  const cleanCode = String(assetCode || '').trim().toUpperCase()
  if (!cleanCode) throw new Error('assetCode is required')

  const payload = {
    assetCode: cleanCode,
    assetType: String(assetType || 'Streetlight').trim(),
    wardId: String(wardId || 'WARD-01').trim(),
    department: String(department || 'Electricity').trim(),
    category: category || inferCategoryForAssetType(assetType),
    latitude: latitude !== null && latitude !== '' ? Number(latitude) : null,
    longitude: longitude !== null && longitude !== '' ? Number(longitude) : null,
    address: String(address || '').trim(),
    createdBy: actorUid || null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }

  await setDoc(doc(customDb, 'assets', cleanCode), payload, { merge: true })
  return payload
}

export async function getQrAssetByCode(assetCode, customDb = db) {
  const cleanCode = String(assetCode || '').trim().toUpperCase()
  if (!cleanCode) return null
  const snap = await getDoc(doc(customDb, 'assets', cleanCode))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export function subscribeQrAssets(onData, onError, customDb = db) {
  const q = query(collection(customDb, 'assets'), orderBy('assetCode', 'asc'))
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
    },
    onError
  )
}
