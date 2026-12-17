export const ANNOTATION_SURFACE = '#8c9fb1';
export const ANNOTATION_ON_SURFACE = '#ffffff';
export const ANNOTATION_ACTIVE = '#203360';

const HOVER_WASH = 'rgba(255, 255, 255, 0.18)';
const ACTIVE_WASH = 'rgba(255, 255, 255, 0.55)';
const HAIRLINE = 'rgba(255, 255, 255, 0.45)';

export const annotationPaperSx = {
  bgcolor: ANNOTATION_SURFACE,
  color: ANNOTATION_ON_SURFACE,
};

export const annotationIconSx = {
  color: ANNOTATION_ON_SURFACE,
  '&:hover': { bgcolor: HOVER_WASH },
  '&:active': { color: ANNOTATION_ACTIVE, bgcolor: ACTIVE_WASH },
};

export const annotationToggleSx = {
  color: ANNOTATION_ON_SURFACE,
  border: 'none',
  '&.MuiToggleButtonGroup-grouped': { border: 'none' },
  '&.MuiToggleButtonGroup-grouped:not(:first-of-type)': {
    border: 'none',
    marginLeft: 0,
    marginTop: 0,
  },
  '&:hover': { bgcolor: HOVER_WASH },
  '&.Mui-selected': {
    color: ANNOTATION_ACTIVE,
    bgcolor: ACTIVE_WASH,
    '&:hover': { bgcolor: ACTIVE_WASH },
  },
};

export const annotationDividerSx = {
  width: '1px',
  alignSelf: 'stretch',
  bgcolor: HAIRLINE,
};

export const annotationLabelSx = {
  color: ANNOTATION_ON_SURFACE,
};

export const annotationSliderSx = {
  color: ANNOTATION_ON_SURFACE,
  '& .MuiSlider-thumb': {
    bgcolor: ANNOTATION_ON_SURFACE,
    border: `2px solid ${ANNOTATION_ON_SURFACE}`,
  },
  '& .MuiSlider-track': {
    bgcolor: ANNOTATION_ON_SURFACE,
    border: `1px solid ${ANNOTATION_ON_SURFACE}`,
    opacity: 1,
  },
  '& .MuiSlider-rail': { bgcolor: ANNOTATION_ON_SURFACE, opacity: 0.55 },
};

export function swatchBorder(isSelected: boolean): string {
  return isSelected ? `3px solid ${ANNOTATION_ACTIVE}` : `1px solid ${HAIRLINE}`;
}
