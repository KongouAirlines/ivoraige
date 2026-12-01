import React from 'react'
import { Icon } from './ui.jsx'

export function Brand() {
  return <a href="#/" className="brand" data-ui="brand" aria-label="ivoraige 主页">
    <span className="brand-art" aria-hidden="true" />
  </a>
}

export function WorkspaceNav({ pages, path, active }) {
  return <nav className="workspace-nav" aria-label="主导航">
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
