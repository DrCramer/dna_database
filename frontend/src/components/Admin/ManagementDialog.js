import React, { useEffect, useId, useRef } from 'react';
import UiIcon from '../Common/UiIcon';

export default function ManagementDialog({ title, onClose, busy = false, children, wide = false }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const element = ref.current;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog ref={ref} className={`management-dialog ${wide ? 'modal-lg' : 'modal-md'}`}
    aria-labelledby={titleId} onCancel={event => {
      event.preventDefault();
      if (!busy) onClose();
    }}>
    <div className="modal-header">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="modal-close" aria-label="Закрыть" disabled={busy} onClick={onClose}>
        <UiIcon name="close" />
      </button>
    </div>
    <div className="modal-body">{children}</div>
  </dialog>;
}
