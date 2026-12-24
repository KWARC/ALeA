import {
  Box,
  Button,
  Divider,
  List,
  ListItem,
  ListItemText,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  getAcl,
  getAclUserDetails,
  getUserSuggestions,
  getAllAclMembers,
  isMember,
  isUserMember,
  deleteAcl,
  hasAclAssociatedResources,
  getAllResourceActions,
} from '@alea/spec';
import { personLabel } from '@alea/utils';
import EditIcon from '@mui/icons-material/Edit';
import { Delete } from '@mui/icons-material';
import { NextPage } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/router';
import React, { useEffect, useState } from 'react';
import AclDisplay from '../../components/AclDisplay';
import MainLayout from '../../layouts/MainLayout';
import { ConfirmationDialog } from '../../components/confirmation-dialog/ConfirmationDialog';
interface MemberNameAndId {
  fullName: string;
  userId: string;
}
const AclId: NextPage = () => {
  const router = useRouter();
  const { query } = router;
  const aclId = query.aclId as string;
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [acls, setAcls] = useState<string[]>([]);
  const [directMembersNamesAndIds, setDirectMembersNamesAndIds] = useState<MemberNameAndId[]>([]);
  const [desc, setDesc] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [updaterACLId, setUpdaterACLId] = useState<string | null>(null);
  const [userIsMember, setUserIsMember] = useState<boolean>(false);
  const [userIdInput, setUserIdInput] = useState<string>('');
  const [membershipStatus, setMembershipStatus] = useState<string>('');
  const [isUpdaterMember, setIsUpdaterMember] = useState<boolean>(false);
  const [allMemberNamesAndIds, setAllMemberNamesAndIds] = useState<any[]>([]);
  const [showAllMembers, setShowAllMembers] = useState<boolean>(false);
  const [hasAssociatedResources, setHasAssociatedResources] = useState<boolean>(false);
  const [resourceActions, setResourceActions] = useState<any[]>([]);
  const [accessDenied, setAccessDenied] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [aclLoaded, setAclLoaded] = useState(false);

  const handleOpenDeleteDialog = () => {
    setDeleteError('');
    if (!hasAssociatedResources) {
      setDeleteDialogOpen(true);
    }
  };

  const handleDeleteConfirm = async () => {
    try {
      if (aclId) {
        await deleteAcl(aclId);
        setDeleteDialogOpen(false);
        router.push('/acl');
      }
    } catch (e: any) {
      console.error('Error deleting ACL:', e);
      setDeleteError(
        e.response?.data?.message ||
          'Failed to delete ACL. It might be assigned to resources or have other dependencies.'
      );
    }
  };

  const handleDeleteCancel = () => {
    setDeleteDialogOpen(false);
    setDeleteError('');
  };

  async function getMembers(): Promise<boolean> {
    try {
      const acl = await getAcl(aclId);
      setAccessDenied(false);
      setLoadError('');
      setAclLoaded(true);
      setDesc(acl?.description ?? null);
      setUpdaterACLId(acl?.updaterACLId);
      setIsOpen(acl?.isOpen);
      setIsUpdaterMember(true);
      const aclIds = new Set<string>();
      const aclUserDetails = await getAclUserDetails(aclId);
      acl.memberACLIds.forEach((m) => aclIds.add(m));
      setDirectMembersNamesAndIds(aclUserDetails);
      setAcls(Array.from(aclIds));
      return true;
    } catch (e: any) {
      console.error('Error fetching ACL members:', e);
      setDesc(null);
      setUpdaterACLId(null);
      setIsOpen(false);
      setIsUpdaterMember(false);
      setDirectMembersNamesAndIds([]);
      setAcls([]);
      setAclLoaded(false);
      const status = e?.response?.status;
      if (status === 403) {
        setAccessDenied(true);
        setLoadError('');
      } else if (status === 404) {
        setAccessDenied(false);
        setLoadError('No ACL with this id was found.');
      } else {
        setAccessDenied(false);
        setLoadError('Failed to load ACL.');
      }
      return false;
    }
  }

  async function getAllMembersOfAcl() {
    if (allMemberNamesAndIds.length === 0 || !showAllMembers) {
      try {
        const data: { fullName: string; userId: string }[] = await getAllAclMembers(aclId);
        setAllMemberNamesAndIds(data);
      } catch (e) {
        console.error('Error fetching all ACL members:', e);
      }
    }
    setShowAllMembers(!showAllMembers);
  }

  async function handleCheckUser() {
    try {
      const email = userIdInput.trim().toLowerCase();
      const person = (await getUserSuggestions(email)).find((p) => p.email.toLowerCase() === email);
      if (!person) {
        setMembershipStatus(`No account with the email ${userIdInput}.`);
        return;
      }
      const res: boolean = await isMember(aclId, person.userId);
      setMembershipStatus(
        res
          ? `${userIdInput} is a member of this ACL.`
          : `${userIdInput} is not a member of this ACL.`
      );
    } catch (e) {
      console.error('Error checking user membership:', e);
      setMembershipStatus(`Error checking membership for ${userIdInput}.`);
    }
  }

  useEffect(() => {
    if (!aclId) return;
    setShowAllMembers(false);
    setAllMemberNamesAndIds([]);
    setResourceActions([]);
    setAclLoaded(false);
    setAccessDenied(false);
    setLoadError('');

    const load = async () => {
      const canView = await getMembers();
      if (!canView) {
        setUserIsMember(false);
        setHasAssociatedResources(false);
        return;
      }
      try {
        const [userMemberStatus, hasResources, allResourceActions] = await Promise.all([
          isUserMember(aclId),
          hasAclAssociatedResources(aclId),
          getAllResourceActions().catch(() => []),
        ]);
        setUserIsMember(userMemberStatus);
        setHasAssociatedResources(hasResources);
        const linked = (allResourceActions || []).filter((entry: any) => entry.aclId === aclId);
        setResourceActions(linked);
      } catch (error) {
        console.error('Error fetching ACL status or resources:', error);
        setUserIsMember(false);
        setHasAssociatedResources(false);
      }
    };
    load();
  }, [aclId]);

  return (
    <MainLayout>
      <Box
        sx={{
          m: '0 auto',
          maxWidth: '800px',
          p: '10px',
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
        <Box
          sx={{
            padding: '16px',
            margin: '16px 0',
            fontFamily: 'Arial, sans-serif',
          }}
        >
          {accessDenied && (
            <Typography variant="h6" color="error" sx={{ mb: 2 }}>
              You do not have access to this ACL. Only members of its updater ACL can view it.
            </Typography>
          )}
          {loadError && (
            <Typography variant="h6" color="error" sx={{ mb: 2 }}>
              {loadError}
            </Typography>
          )}
          {aclLoaded && !accessDenied && !loadError && (
            <>
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
            }}
          >
            <Typography variant="h4" color="primary" gutterBottom sx={{ flexShrink: 0 }}>
              {aclId}
            </Typography>

            <Box sx={{ display: 'flex', alignItems: 'center', gap: '15px' }}>
              <Tooltip
                title={
                  userIsMember ? 'You are a member of this ACL' : 'You are not a member of this ACL'
                }
              >
                <Box
                  sx={{
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    backgroundColor: userIsMember ? 'green' : 'red',
                    flexShrink: 0,
                  }}
                ></Box>
              </Tooltip>
              {isUpdaterMember && (
                <>
                  <Button
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      backgroundColor: 'primary.main',
                      color: 'background.paper',
                      '&:hover': {
                        backgroundColor: '#1a294d',
                      },
                      flexShrink: 0,
                    }}
                    variant="contained"
                    startIcon={<EditIcon />}
                    onClick={() => router.push(`/acl/edit/${aclId}`)}
                  >
                    Edit
                  </Button>

                  <Tooltip
                    title={
                      hasAssociatedResources
                        ? 'Cannot delete: This ACL is associated with resources.'
                        : 'Delete this ACL'
                    }
                  >
                    <span>
                      {' '}
                      <Button
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          backgroundColor: '#d32f2f',
                          color: 'background.paper',
                          '&:hover': {
                            backgroundColor: '#b00020',
                          },
                          flexShrink: 0,
                        }}
                        variant="contained"
                        startIcon={<Delete />}
                        onClick={handleOpenDeleteDialog}
                        disabled={hasAssociatedResources}
                      >
                        Delete
                      </Button>
                    </span>
                  </Tooltip>
                </>
              )}
            </Box>
          </Box>
          {desc && (
            <Typography variant="subtitle1" color="textSecondary" sx={{ mt: 2 }}>
              Description: {desc}
            </Typography>
          )}
          <Typography variant="subtitle1" color="textSecondary">
            Open: {isOpen ? 'Yes' : 'No'}
          </Typography>
          {updaterACLId && (
            <Typography variant="subtitle1" color="textSecondary">
              Updater:{' '}
              <Link href={`/acl/${updaterACLId}`} passHref>
                <Typography
                  variant="subtitle1"
                  color="secondary"
                  component="a"
                  sx={{
                    textDecoration: 'underline',
                    cursor: 'pointer',
                  }}
                >
                  <AclDisplay aclId={updaterACLId} />
                </Typography>
              </Link>
            </Typography>
          )}

          <Box
            sx={{
              marginTop: '32px',
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
            }}
          >
            <TextField
              label="Email"
              variant="outlined"
              size="small"
              value={userIdInput}
              onChange={(e) => setUserIdInput(e.target.value)}
            />
            <Button variant="contained" color="primary" onClick={handleCheckUser}>
              Check Membership
            </Button>
          </Box>
          {membershipStatus && (
            <Typography sx={{ marginTop: '16px' }}>{membershipStatus}</Typography>
          )}

          {acls.length !== 0 && (
            <Box sx={{ marginTop: '32px' }}>
              <Typography variant="h6" color="secondary" gutterBottom>
                Member ACLs
              </Typography>
              <List>
                {acls.map((aclIdItem, index) => (
                  <React.Fragment key={aclIdItem}>
                    <ListItem
                      component="a"
                      href={`/acl/${aclIdItem}`}
                      sx={{ '&:hover': { backgroundColor: 'rgba(0, 0, 0, 0.04)' } }}
                    >
                      <AclDisplay aclId={aclIdItem} />
                    </ListItem>
                    {index < acls.length - 1 && <Divider />}
                  </React.Fragment>
                ))}
              </List>
            </Box>
          )}

          {directMembersNamesAndIds.length !== 0 && (
            <Box sx={{ marginTop: '32px' }}>
              <Typography variant="h6" color="secondary" gutterBottom>
                Direct Members
              </Typography>
              <List>
                {directMembersNamesAndIds.map((user, index) => (
                  <React.Fragment key={user.userId}>
                    <ListItem
                      component="a"
                      sx={{ '&:hover': { backgroundColor: 'rgba(0, 0, 0, 0.04)' } }}
                    >
                      <ListItemText
                        primary={
                          <>
                            {personLabel(user)}
                          </>
                        }
                      />
                    </ListItem>
                    {index < directMembersNamesAndIds.length - 1 && <Divider />}
                  </React.Fragment>
                ))}
              </List>
            </Box>
          )}

          <Button
            sx={{
              mt: '32px',
              display: 'flex',
              alignItems: 'center',
              backgroundColor: 'primary.main',
              color: 'background.paper',
              '&:hover': {
                backgroundColor: '#1a294d',
              },
            }}
            variant="contained"
            onClick={getAllMembersOfAcl}
          >
            {showAllMembers ? 'Hide All Members' : 'Show All Members'}
          </Button>

          {allMemberNamesAndIds.length !== 0 && showAllMembers && (
            <Box sx={{ marginTop: '32px' }}>
              <Typography variant="h6" color="secondary" gutterBottom>
                All Members Of {aclId}
              </Typography>
              <List>
                {allMemberNamesAndIds.map((user, index) => (
                  <React.Fragment key={user.userId}>
                    <ListItem
                      component="a"
                      sx={{ '&:hover': { backgroundColor: 'rgba(0, 0, 0, 0.04)' } }}
                    >
                      <ListItemText primary={personLabel(user)} />
                    </ListItem>
                    {index < allMemberNamesAndIds.length - 1 && <Divider />}
                  </React.Fragment>
                ))}
              </List>
            </Box>
          )}

          {resourceActions.length !== 0 && (
            <Box sx={{ marginTop: '32px' }}>
              <Typography variant="h6" color="secondary" gutterBottom>
                Resources linked to this ACL
              </Typography>
              <List>
                {resourceActions.map((entry, index) => (
                  <React.Fragment key={`${entry.resourceId}-${entry.actionId}`}>
                    <ListItem sx={{ '&:hover': { backgroundColor: 'rgba(0, 0, 0, 0.04)' } }}>
                      <ListItemText
                        primary={entry.resourceId}
                        secondary={`Action: ${entry.actionId}`}
                      />
                    </ListItem>
                    {index < resourceActions.length - 1 && <Divider />}
                  </React.Fragment>
                ))}
              </List>
            </Box>
          )}

          {resourceActions.length === 0 && hasAssociatedResources === false && (
            <Box sx={{ marginTop: '32px' }}>
              <Typography variant="body2" color="textSecondary">
                No resources are currently linked to this ACL.
              </Typography>
            </Box>
          )}
            </>
          )}
        </Box>
      </Box>
      <ConfirmationDialog
        open={deleteDialogOpen}
        onClose={handleDeleteCancel}
        onConfirm={handleDeleteConfirm}
        error={deleteError}
        aclId={aclId}
      />
    </MainLayout>
  );
};
export default AclId;
