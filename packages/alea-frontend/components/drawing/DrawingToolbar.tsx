import BlockIcon from '@mui/icons-material/Block';
import CreateIcon from '@mui/icons-material/Create';
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep';
import LibraryAddCheckIcon from '@mui/icons-material/LibraryAddCheck';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import NearMeIcon from '@mui/icons-material/NearMe';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Menu,
  MenuItem,
  Paper,
  Slider,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { ToolbarDock, setToolbarDock } from '../annotations/annotationMode';
import {
  annotationDividerSx,
  annotationIconSx,
  annotationLabelSx,
  annotationPaperSx,
  annotationSliderSx,
  annotationToggleSx,
  swatchBorder,
} from '../annotations/annotationTheme';
import { COLOR_LABELS, HIGHLIGHT_COLORS } from '../highlighter/highlightAnchor';
import { DrawingTool } from './drawingGeometry';

const DOCK_OPTIONS: ToolbarDock[] = ['top', 'right', 'bottom', 'left'];

const DOCK_LABELS: Record<ToolbarDock, string> = {
  top: 'Dock to top',
  right: 'Dock to right',
  bottom: 'Dock to bottom',
  left: 'Dock to left',
};

interface DrawingToolbarProps {
  tool: DrawingTool;
  color: string;
  thickness: number;
  count: number;
  dock: ToolbarDock;
  additive: boolean;
  onToolChange: (tool: DrawingTool) => void;
  onColorChange: (color: string) => void;
  onThicknessChange: (thickness: number) => void;
  onThicknessCommitted: () => void;
  onClearAll: () => void;
  onAdditiveChange: (additive: boolean) => void;
}

export function DrawingToolbar({
  tool,
  color,
  thickness,
  count,
  dock,
  additive,
  onToolChange,
  onColorChange,
  onThicknessChange,
  onThicknessCommitted,
  onClearAll,
  onAdditiveChange,
}: DrawingToolbarProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [dockAnchor, setDockAnchor] = useState<HTMLElement | null>(null);
  const dividerSx = dividerSxFor(dock);

  return (
    <>
      <Paper
        elevation={6}
        data-alea-drawing-ui="true"
        onMouseDown={(e) => e.preventDefault()}
        sx={toolbarSxFor(dock)}
      >
        <ToggleButtonGroup
          exclusive
          size="small"
          value={tool}
          orientation={dock === 'left' || dock === 'right' ? 'vertical' : 'horizontal'}
          onChange={(_, next) => next && onToolChange(next as DrawingTool)}
        >
          <ToggleButton
            value="off"
            data-alea-drawing-ui="true"
            aria-label="Annotation off"
            sx={annotationToggleSx}
          >
            <Tooltip title="Off">
              <BlockIcon fontSize="small" />
            </Tooltip>
          </ToggleButton>
          <ToggleButton
            value="pen"
            data-alea-drawing-ui="true"
            aria-label="Pen"
            sx={annotationToggleSx}
          >
            <Tooltip title="Draw">
              <CreateIcon fontSize="small" />
            </Tooltip>
          </ToggleButton>
          <ToggleButton
            value="select"
            data-alea-drawing-ui="true"
            aria-label="Select drawings"
            sx={annotationToggleSx}
          >
            <Tooltip title="Select">
              <NearMeIcon fontSize="small" />
            </Tooltip>
          </ToggleButton>
        </ToggleButtonGroup>

        <Box sx={dividerSx} />

        <Box
          sx={{
            display: 'flex',
            gap: '4px',
            flexDirection: dock === 'left' || dock === 'right' ? 'column' : 'row',
          }}
        >
          {Object.entries(HIGHLIGHT_COLORS).map(([name, hex]) => (
            <Tooltip key={name} title={COLOR_LABELS[name] || name}>
              <IconButton
                size="small"
                data-alea-drawing-ui="true"
                aria-label={`Ink ${name}`}
                onClick={() => onColorChange(hex)}
                sx={{
                  width: 24,
                  height: 24,
                  bgcolor: hex,
                  border: swatchBorder(color === hex),
                  '&:hover': { bgcolor: hex, opacity: 0.85 },
                }}
              />
            </Tooltip>
          ))}
        </Box>

        {tool === 'pen' && (
          <>
            <Box sx={dividerSx} />
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                flexDirection: dock === 'left' || dock === 'right' ? 'column' : 'row',
              }}
            >
              <Typography variant="caption" sx={annotationLabelSx}>
                Size
              </Typography>
              <Slider
                size="small"
                min={1}
                max={8}
                step={0.5}
                value={thickness}
                data-alea-drawing-ui="true"
                orientation={dock === 'left' || dock === 'right' ? 'vertical' : 'horizontal'}
                onChange={(_, value) => onThicknessChange(value as number)}
                onChangeCommitted={() => onThicknessCommitted()}
                sx={{
                  ...annotationSliderSx,
                  ...(dock === 'left' || dock === 'right' ? { height: 72 } : { width: 72 }),
                }}
              />
              <Typography variant="caption" sx={annotationLabelSx}>
                {thickness}
              </Typography>
            </Box>
          </>
        )}

        {tool === 'select' && (
          <>
            <Box sx={dividerSx} />
            <Tooltip title="Add to selection on tap (shift-click does the same)">
              <ToggleButton
                size="small"
                value="additive"
                selected={additive}
                data-alea-drawing-ui="true"
                aria-label="Add to selection"
                onChange={() => onAdditiveChange(!additive)}
                sx={annotationToggleSx}
              >
                <LibraryAddCheckIcon fontSize="small" />
              </ToggleButton>
            </Tooltip>
          </>
        )}

        <Box sx={dividerSx} />
        <Tooltip title="Move this toolbar">
          <IconButton
            size="small"
            data-alea-drawing-ui="true"
            aria-label="Dock toolbar"
            onClick={(e) => setDockAnchor(e.currentTarget)}
            sx={annotationIconSx}
          >
            <OpenWithIcon fontSize="small" />
          </IconButton>
        </Tooltip>

        {count > 0 && (
          <>
            <Box sx={dividerSx} />
            <Tooltip title="Clear all drawings on this page">
              <IconButton
                size="small"
                data-alea-drawing-ui="true"
                aria-label="Clear all drawings"
                onClick={() => setConfirmOpen(true)}
                sx={annotationIconSx}
              >
                <DeleteSweepIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </>
        )}
      </Paper>

      <Menu anchorEl={dockAnchor} open={!!dockAnchor} onClose={() => setDockAnchor(null)}>
        {DOCK_OPTIONS.map((option) => (
          <MenuItem
            key={option}
            selected={option === dock}
            data-alea-drawing-ui="true"
            onClick={() => {
              setToolbarDock(option);
              setDockAnchor(null);
            }}
          >
            {DOCK_LABELS[option]}
          </MenuItem>
        ))}
      </Menu>

      <Dialog open={confirmOpen} onClose={() => setConfirmOpen(false)}>
        <DialogTitle>Clear all drawings?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            This removes all {count} drawings on this page. It cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmOpen(false)}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              setConfirmOpen(false);
              onClearAll();
            }}
          >
            Clear all
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

const DOCK_ANCHOR: Record<ToolbarDock, Record<string, string>> = {
  top: { top: '84px', left: '50%', transform: 'translateX(-50%)' },
  bottom: { bottom: '92px', left: '50%', transform: 'translateX(-50%)' },
  left: { left: '16px', top: '50%', transform: 'translateY(-50%)' },
  right: { right: '16px', top: '50%', transform: 'translateY(-50%)' },
};

export function toolbarSxFor(dock: ToolbarDock) {
  const vertical = dock === 'left' || dock === 'right';
  return {
    position: 'fixed',
    ...DOCK_ANCHOR[dock],
    zIndex: 1300,
    display: 'flex',
    flexDirection: vertical ? 'column' : 'row',
    alignItems: 'center',
    gap: '8px',
    p: vertical ? '10px 6px' : '6px 10px',
    borderRadius: '999px',
    ...annotationPaperSx,
  };
}

function dividerSxFor(dock: ToolbarDock) {
  const vertical = dock === 'left' || dock === 'right';
  return {
    ...annotationDividerSx,
    width: vertical ? 'auto' : '1px',
    height: vertical ? '1px' : 'auto',
    alignSelf: 'stretch',
  };
}
