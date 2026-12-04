import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLanguage } from './LanguageContext.jsx';
import './ImageViewer.css';

export function ImageViewer({ images, initialIndex, opener, onClose }) {
  const { t } = useLanguage();
  const [selection, setSelection] = useState({ index: initialIndex, direction: 0, pointer: false, revision: 0 });
  const imageRef = useRef(null);
  const closeRef = useRef(null);
  const dialogRef = useRef(null);

  const close = () => {
    onClose();
    opener?.focus();
  };

  const move = (direction, pointer) => {
    setSelection(previous => {
      const index = Math.max(0, Math.min(images.length - 1, previous.index + direction));
      return index === previous.index ? previous : {
        index,
        direction,
        pointer,
        revision: previous.revision + 1,
      };
    });
  };

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleNavigation = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        opener?.focus();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        setSelection(previous => {
          const index = Math.max(0, Math.min(images.length - 1, previous.index + direction));
          return index === previous.index ? previous : {
            index, direction, pointer: false, revision: previous.revision + 1,
          };
        });
      }
    };
    window.addEventListener('keydown', handleNavigation);
    return () => window.removeEventListener('keydown', handleNavigation);
  }, [images.length, onClose, opener]);

  useLayoutEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    image.style.transition = 'none';
    image.style.transform = '';
    image.style.opacity = '';
    if (!selection.pointer || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    image.style.transform = `translateX(${selection.direction * 12}px)`;
    image.style.opacity = '0.7';
    image.getBoundingClientRect();
    const frame = requestAnimationFrame(() => {
      image.style.transition = '';
      image.style.transform = '';
      image.style.opacity = '';
    });
    return () => cancelAnimationFrame(frame);
  }, [selection]);

  const handleKeyDown = (event) => {
    if (event.key === 'Tab') {
      const buttons = [...dialogRef.current.querySelectorAll('button:not(:disabled)')];
      if (event.shiftKey && document.activeElement === buttons[0]) {
        event.preventDefault();
        buttons[buttons.length - 1]?.focus();
      } else if (!event.shiftKey && document.activeElement === buttons[buttons.length - 1]) {
        event.preventDefault();
        buttons[0]?.focus();
      }
    }
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('imageViewer.dialog')}
      className="image-viewer"
      onKeyDown={handleKeyDown}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <button ref={closeRef} type="button" className="image-viewer__close" aria-label={t('imageViewer.close')} onClick={close}>
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
      {images.length > 1 && (
        <button type="button" className="image-viewer__arrow image-viewer__arrow--previous" aria-label={t('imageViewer.previous')}
          disabled={selection.index === 0} onClick={(event) => move(-1, event.detail > 0)}>
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 18l-6-6 6-6" />
          </svg>
        </button>
      )}
      <img ref={imageRef} src={images[selection.index]} alt={t('imageViewer.image')} className="image-viewer__image" />
      {images.length > 1 && (
        <button type="button" className="image-viewer__arrow image-viewer__arrow--next" aria-label={t('imageViewer.next')}
          disabled={selection.index === images.length - 1} onClick={(event) => move(1, event.detail > 0)}>
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 18l6-6-6-6" />
          </svg>
        </button>
      )}
    </div>
  );
}
