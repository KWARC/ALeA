import { handleViewSource } from '@alea/stex-react-renderer';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  FormControlLabel,
  FormHelperText,
  TextField,
} from '@mui/material';
import { useRouter } from 'next/router';
import { Dispatch, SetStateAction, useEffect, useRef, useState } from 'react';
import { createNewIssue, SelectionContext } from './issueCreator';
import { getLocaleObject } from './lang/utils';
import { useCurrentUser } from '@alea/react-utils';

function getIssueTitle(title: string, description: string) {
  if (title?.trim()?.length > 0) return title;
  const trimmedDescription = description?.trim();
  if (!trimmedDescription?.length) return '';
  if (trimmedDescription.length < 60) return trimmedDescription;
  return trimmedDescription.substring(0, 50) + '...';
}

export function ReportProblemDialog({
  open,
  setOpen,
  selectedText,
  context,
  onCreateIssue,
}: {
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  selectedText: string;
  context: SelectionContext[];
  onCreateIssue: (issueUrl: string) => void;
}) {
  const t = getLocaleObject(useRouter());
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState(false);
  const [postAnonymously, setPostAnonymously] = useState(false);
  const { user } = useCurrentUser();
  const userName = user?.fullName || '';
  const descRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) setCreateError(false);
    if (open && descRef.current) {
      setTimeout(() => descRef.current?.focus(), 100);
    }
  }, [open]);

  const descriptionError = !description?.trim();
  const anyError = descriptionError;

  return (
    <Dialog
      id="report-a-problem-dialog"
      onClose={() => setOpen(false)}
      open={open}
      sx={{ zIndex: 20000 }}
    >
      <Box sx={{ borderBottom: '1px solid #eee', justifyContent: 'center', display: 'flex' }}>
        <h2>{t.reportProblem}</h2>
      </Box>

      <DialogContent>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ color: '#00000099' }}>{t.selectedContent}</span>
          {context[0] && (
            <Button
              variant="contained"
              size="small"
              onClick={() => handleViewSource(context[0].fragmentUri)}
              endIcon={<OpenInNewIcon />}
              sx={{ padding: '2px 6px', minHeight: '24px', fontSize: '0.75rem', mb: 0.5 }}
            >
              {t.viewSource}
            </Button>
          )}
        </Box>

        <Box
          sx={{
            padding: '5px',
            border: '1px solid #777',
            color: '#777',
            borderRadius: '5px',
            maxHeight: '100px',
            overflowY: 'auto',
            mb: 1,
          }}
        >
          {selectedText}
        </Box>

        <FormHelperText sx={{ margin: '0 5px 15px 0' }}>*{t.helperText}</FormHelperText>

        <Box sx={{ mb: 2 }}>
          <TextField
            fullWidth
            label={t.titleLabel}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Box>

        <TextField
          error={descriptionError}
          inputRef={descRef}
          fullWidth
          label={t.issueDescription}
          multiline
          rows={4}
          autoFocus
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          sx={{
            textAlign: 'left',
            borderColor: descriptionError ? 'error.main' : undefined,
          }}
        />

        {!!userName && (
          <FormControlLabel
            control={
              <Checkbox
                checked={postAnonymously}
                onChange={(e) => setPostAnonymously(e.target.checked)}
              />
            }
            label={t.postAnonymously}
          />
        )}
        <i style={{ display: 'block' }}>
          {!postAnonymously && !!userName && t.nameShared.replace('$1', userName)}
          {postAnonymously && !!userName && t.anonymousRegret}
        </i>
        {createError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {t.createIssueFailed}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button disabled={isCreating} onClick={() => setOpen(false)}>
          {t.cancel}
        </Button>
        <Button
          disabled={anyError || isCreating}
          onClick={async () => {
            setIsCreating(true);
            setCreateError(false);
            try {
              const issueLink = await createNewIssue(
                getIssueTitle(title, description),
                description,
                selectedText,
                context,
                postAnonymously ? '' : userName
              );
              if (!issueLink) {
                setCreateError(true);
                alert(t.createIssueFailed);
                return;
              }
              onCreateIssue(issueLink);
              setOpen(false);
            } catch (e) {
              console.error(e);
              setCreateError(true);
              alert(t.createIssueFailed);
            } finally {
              setIsCreating(false);
            }
          }}
          autoFocus
        >
          {t.createIssue}
        </Button>
        {isCreating ? <CircularProgress size={20} sx={{ ml: '5px' }} /> : <Box width={25}></Box>}
      </DialogActions>
    </Dialog>
  );
}
