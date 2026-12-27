import React, { useState } from 'react'
import { useLocale } from './interface-locale.jsx'

export function PdfGuide() {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const desktop = new URLSearchParams(location.search).get('view') === 'desktop'
  const guide = './pdf-guide.html'
  if (!desktop) return <a data-ui="text-link" href={guide} target="_blank" rel="noreferrer">{t('View PDF guide')}</a>
  return <>
    <button type="button" data-ui="text-link" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {open ? t('Hide PDF guide') : t('View PDF guide')}
    </button>
    {open && <iframe src={guide} title={t('PDF guide')} sandbox="" referrerPolicy="no-referrer" />}
  </>
}
