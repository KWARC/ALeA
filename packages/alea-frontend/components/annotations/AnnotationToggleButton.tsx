import EditOffIcon from '@mui/icons-material/EditOff';
import GestureIcon from '@mui/icons-material/Gesture';
import { IconButton, Tooltip } from '@mui/material';
import { useEffect } from 'react';
import {
  hydrateAnnotationMode,
  setAnnotationsEnabled,
  useAnnotationsEnabled,
} from './annotationMode';

export function AnnotationToggleButton() {
  const enabled = useAnnotationsEnabled();

  useEffect(() => {
    hydrateAnnotationMode();
  }, []);

  return (
    <Tooltip
      title={
        enabled
          ? 'Turn off annotation editing (highlights and ink stay visible)'
          : 'Turn on annotation editing'
      }
    >
      <IconButton
        aria-label="Toggle annotation editing"
        aria-pressed={enabled}
        onClick={() => setAnnotationsEnabled(!enabled)}
        sx={{ bgcolor: 'primary.main', ml: '5px' }}
      >
        {enabled ? <GestureIcon htmlColor="white" /> : <EditOffIcon htmlColor="white" />}
      </IconButton>
    </Tooltip>
  );
}
