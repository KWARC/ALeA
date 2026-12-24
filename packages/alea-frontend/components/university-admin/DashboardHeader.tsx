import React from 'react';
import {
  Typography,
  Stack,
  Button,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
} from '@mui/material';

interface DashboardHeaderProps {
  semester: string;
  semesterOptions: string[];
  loadingOptions?: boolean;
  onSemesterChange: (semester: string) => void;
  onToggleSemForm: () => void;
  showSemForm: boolean;
}

export const DashboardHeader: React.FC<DashboardHeaderProps> = ({
  semester,
  semesterOptions,
  loadingOptions = false,
  onSemesterChange,
  onToggleSemForm,
  showSemForm,
}) => {
  return (
    <>
      <Typography
        variant="h4"
        gutterBottom
        sx={{
          fontWeight: 700,
          color: (theme) => (theme.palette.mode === 'dark' ? 'text.primary' : 'primary.main'),
          letterSpacing: 1,
        }}
      >
        University Admin Dashboard
      </Typography>
      <Stack direction="row" spacing={2} mb={3}>
        {!showSemForm && (
          <FormControl size="small" sx={{ minWidth: 160 }}>
            <InputLabel id="semester-select-label">Semester</InputLabel>
            <Select
              labelId="semester-select-label"
              value={semester}
              label="Semester"
              onChange={(e) => onSemesterChange(e.target.value)}
              disabled={loadingOptions}
            >
              {loadingOptions ? (
                <MenuItem disabled>Loading...</MenuItem>
              ) : (
                semesterOptions.map((opt) => (
                  <MenuItem key={opt} value={opt}>
                    {opt}
                  </MenuItem>
                ))
              )}
            </Select>
          </FormControl>
        )}
        <Button
          variant="outlined"
          color="primary"
          sx={{ fontWeight: 600 }}
          onClick={onToggleSemForm}
        >
          {showSemForm ? 'Exit' : 'Create New Semester'}
        </Button>
      </Stack>
    </>
  );
};
