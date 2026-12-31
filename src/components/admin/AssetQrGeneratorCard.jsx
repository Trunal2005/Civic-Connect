import { useState, useEffect } from 'react'
import QRCode from 'qrcode'
import { Download, Printer, QrCode, Plus } from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuth } from '@/hooks/useAuth'
import { registerQrAsset, subscribeQrAssets } from '@/firebase/qrAssets'
import { getNormalizedWards } from '@/utils/wardBoundaries'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'

const ASSET_TYPES = ['Streetlight', 'Water Valve', 'Storm Drain', 'Public Bin', 'Road Segment', 'Traffic Signal']
const DEPARTMENTS = ['Electricity', 'Water', 'Sanitation', 'Roads', 'Public Safety']

export function AssetQrGeneratorCard() {
  const { user } = useAuth()
  const wards = getNormalizedWards()

  const [assets, setAssets] = useState([])
  const [selectedAsset, setSelectedAsset] = useState(null)
  const [qrDataUrl, setQrDataUrl] = useState('')

  const [assetCode, setAssetCode] = useState('')
  const [assetType, setAssetType] = useState('Streetlight')
  const [wardId, setWardId] = useState(wards[0]?.wardId || 'WARD-01')
  const [department, setDepartment] = useState('Electricity')
  const [latitude, setLatitude] = useState('19.0760')
  const [longitude, setLongitude] = useState('72.8777')
  const [address, setAddress] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    return subscribeQrAssets(
      (list) => {
        setAssets(list)
        if (!selectedAsset && list.length > 0) {
          setSelectedAsset(list[0])
        }
      },
      () => {}
    )
  }, [selectedAsset])

  useEffect(() => {
    if (!selectedAsset?.assetCode) {
      setQrDataUrl('')
      return
    }
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://civicconnect.gov'
    const targetUrl = `${origin}/report?asset=${encodeURIComponent(selectedAsset.assetCode)}`
    QRCode.toDataURL(targetUrl, { width: 220, margin: 2 })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''))
  }, [selectedAsset])

  const handleRegister = async (e) => {
    e.preventDefault()
    if (!assetCode.trim()) {
      toast.error('Please enter an Asset Code (e.g. SL-W01-104).')
      return
    }
    setSaving(true)
    try {
      const saved = await registerQrAsset({
        assetCode,
        assetType,
        wardId,
        department,
        latitude,
        longitude,
        address,
        actorUid: user?.uid,
      })
      setSelectedAsset(saved)
      setAssetCode('')
      setAddress('')
      toast.success(`Asset ${saved.assetCode} registered & QR generated!`)
    } catch (err) {
      toast.error(err?.message || 'Failed to register asset')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="mb-6" data-testid="asset-qr-generator-card">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <QrCode className="h-4 w-4 text-primary-600" />
          Municipal Asset QR Code Tagging &amp; Scan-to-Report
        </CardTitle>
      </CardHeader>

      <CardContent className="grid gap-6 lg:grid-cols-[1.3fr_0.7fr]">
        <div className="space-y-4">
          <form onSubmit={handleRegister} className="grid gap-3 sm:grid-cols-3 items-end">
            <div className="space-y-1">
              <Label className="text-xs">Asset Code</Label>
              <Input
                value={assetCode}
                onChange={(e) => setAssetCode(e.target.value)}
                placeholder="SL-W01-104"
                className="h-8 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Asset Type</Label>
              <select
                value={assetType}
                onChange={(e) => setAssetType(e.target.value)}
                className="w-full h-8 rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 text-xs"
              >
                {ASSET_TYPES.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Ward</Label>
              <select
                value={wardId}
                onChange={(e) => setWardId(e.target.value)}
                className="w-full h-8 rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 text-xs"
              >
                {wards.map((w) => (
                  <option key={w.wardId} value={w.wardId}>{w.wardId}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Department</Label>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full h-8 rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 text-xs"
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Latitude</Label>
              <Input value={latitude} onChange={(e) => setLatitude(e.target.value)} className="h-8 text-xs" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Longitude</Label>
              <Input value={longitude} onChange={(e) => setLongitude(e.target.value)} className="h-8 text-xs" />
            </div>
            <div className="sm:col-span-2 space-y-1">
              <Label className="text-xs">Location / Landmark</Label>
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Corner of MG Road & 4th Cross"
                className="h-8 text-xs"
              />
            </div>
            <Button type="submit" size="sm" disabled={saving} className="h-8 gap-1 text-xs">
              <Plus className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Generate QR'}
            </Button>
          </form>

          {assets.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-2 border-t border-gray-100 dark:border-gray-800">
              {assets.slice(0, 12).map((a) => (
                <button
                  key={a.assetCode}
                  type="button"
                  onClick={() => setSelectedAsset(a)}
                  className={`rounded-md border px-2 py-1 text-[11px] font-mono transition ${
                    selectedAsset?.assetCode === a.assetCode
                      ? 'border-primary-600 bg-primary-50 text-primary-700 dark:bg-primary-950/40 dark:text-primary-300'
                      : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  {a.assetCode}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-gray-300 dark:border-gray-700 p-4 text-center space-y-3">
          {selectedAsset && qrDataUrl ? (
            <>
              <img
                src={qrDataUrl}
                alt={`QR Code for ${selectedAsset.assetCode}`}
                className="h-40 w-40 rounded-lg border border-gray-200 bg-white p-1"
              />
              <div>
                <Badge variant="outline" className="font-mono text-xs">
                  {selectedAsset.assetCode}
                </Badge>
                <p className="text-xs text-gray-500 mt-1">
                  {selectedAsset.assetType} • {selectedAsset.wardId}
                </p>
                <p className="text-[10px] font-mono text-gray-400 mt-0.5">
                  /report?asset={selectedAsset.assetCode}
                </p>
              </div>
              <div className="flex items-center gap-2 print:hidden">
                <Button size="sm" variant="outline" className="h-7 text-xs gap-1" asChild>
                  <a href={qrDataUrl} download={`${selectedAsset.assetCode}-qr.png`}>
                    <Download className="h-3 w-3" /> PNG
                  </a>
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  className="h-7 text-xs gap-1"
                  onClick={() => window.print()}
                >
                  <Printer className="h-3 w-3" /> Print Tag
                </Button>
              </div>
            </>
          ) : (
            <p className="text-xs text-gray-500">
              Register or select an asset to preview its printable Scan-to-Report QR tag.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
