import React, { cloneElement, useId } from 'react'

export function SettingRow({ label, note, children }) {
  const id = useId()
  return <div className="setting-row">
    <div className="setting-row-copy">
      <label htmlFor={id}>{label}</label>
      {note && <small id={id + '-note'}>{note}</small>}
    </div>
    <div className="setting-row-control">
      {cloneElement(children, { id, 'aria-describedby': note ? id + '-note' : undefined })}
    </div>
  </div>
}

export function SettingSwitch({ checked, disabled, onChange, ...attrs }) {
  return <button {...attrs} type="button" role="switch" data-ui="switch" className="setting-switch"
    aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
    <span aria-hidden="true" />
  </button>
}
