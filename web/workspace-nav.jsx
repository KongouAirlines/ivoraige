import { useLocale } from './interface-locale.jsx'
import React from 'react'
import { Icon } from './ui.jsx'

export function Brand() {
  const { t } = useLocale()
  return <a href="#/" className="brand" data-ui="brand" aria-label={t('ivoraige home')}>
    <span className="brand-art" aria-hidden="true" />
  </a>
}

export function WorkspaceNav({ pages, path, active }) {
  const { t } = useLocale()
  return <nav className="workspace-nav" aria-label={t('Main navigation')}>
    {pages.filter(([href]) => href !== '/workbench').map(([href, label, icon]) => {
      const inDocument = href === '/documents' && path.startsWith('/workbench/')
      const current = (href === '/' ? path === href : path.startsWith(href)) || inDocument
      return <a key={href} data-ui="navigation" href={`#${href}`} title={label} aria-label={label}
        aria-current={inDocument ? 'location' : current ? 'page' : undefined} className={current ? 'selected' : undefined}>
        <Icon name={icon} /><span className="nav-text">{label}</span>
        {href === '/tasks' && active > 0 && <b className="badge">{active}</b>}
      </a>
    })}
  </nav>
}
