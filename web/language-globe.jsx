// SPDX-License-Identifier: MIT
import React, { useLayoutEffect, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { greetings } from './globe-layout.mjs'
import { mountGlobe } from './globe-motion.mjs'
import './language-globe.css'

export function LanguageGlobe({ selected, selectable, onSelect, mode, paused = false }) {
  const { t, languageName } = useLocale()
  const svg = useRef(null)
  const motion = useRef(null)
  // The home globe is freely explorable. Only a configuration step may
  // supply an actual choice handler and a matching list of valid codes.
  const [explore, setExplore] = useState(null)
  const key = selected.join()
  const active = !onSelect && explore?.key === key ? [explore.code] : selected
  const choose = onSelect ?? (code => setExplore({ key, code }))
  useLayoutEffect(() => {
    const controller = mountGlobe(svg.current)
    motion.current = controller
    return () => controller.dispose()
  }, [])
  useLayoutEffect(() => {
    motion.current.update({ selected: active, selectable, onSelect: choose, mode, paused })
  })

  return <svg ref={svg} viewBox="-270 -270 540 540" className="language-globe" data-mode={mode}
    role="group" tabIndex={paused ? -1 : 0} aria-label={t('Language globe')}
    aria-description={t('Drag or use the arrow keys to rotate. Press Enter to choose the nearest greeting.')}>
    <g className="globe-orbit" aria-hidden="true" transform="rotate(-23.4)">
      <circle r="222" />
      <ellipse rx="222" ry="46" />
      <path d="M0 -252V-222 M0 222V252" />
      <circle r="3.4" cy="-252" /><circle r="3.4" cy="252" />
    </g>
    <g aria-hidden="true" className="globe-words">
      {greetings.map(({ code, text }) =>
        <text key={code} lang={code} data-accent={active.indexOf(code)} opacity="0"
          textAnchor="middle" dominantBaseline="central" fontSize="30">
          {text}
        </text>)}
    </g>
    <desc>{active.map(languageName).join(' · ')}</desc>
  </svg>
}
