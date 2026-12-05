import { Modal } from '@/components/ui/Modal';
import './DcPhotoViewer.css';

interface DcPhotoViewerProps {
  isOpen: boolean;
  onClose: () => void;
  src: string | null;
  subtitle?: string;
}

export function DcPhotoViewer({ isOpen, onClose, src, subtitle }: DcPhotoViewerProps) {
  return (
    <Modal isOpen={isOpen && Boolean(src)} onClose={onClose} title="DC photo" subtitle={subtitle} size="lg">
      {src && <img className="dc-photo-full" src={src} alt="Ramani Motors work order (DC)" />}
    </Modal>
  );
}
