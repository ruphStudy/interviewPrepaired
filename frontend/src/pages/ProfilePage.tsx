import React, { useState } from 'react';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import AuthenticatedLayout from '../components/AuthenticatedLayout';
import { API_BASE_URL } from '../config/api.config';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import { Mail, BadgeCheck, BarChart3 } from 'lucide-react';

/** Mirrors the User schema's name rules (required after trimming, at most 50 characters) and its messages. */
const PROFILE_NAME_MAX_LENGTH = 50;
function validateProfileName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Please add a name';
  if (name.length > PROFILE_NAME_MAX_LENGTH) return `Name cannot be more than ${PROFILE_NAME_MAX_LENGTH} characters`;
  return null;
}

const getInitials = (name: string) =>
  name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .substring(0, 2);

interface ProfileInfoRowProps {
  label: string;
  value: string;
  icon?: React.ReactNode;
}

const ProfileInfoRow: React.FC<ProfileInfoRowProps> = ({ label, value, icon }) => (
  <div className="flex items-center justify-between py-3 border-b border-mentor-border last:border-b-0">
    <span className="text-sm text-mentor-text-secondary flex items-center gap-2">
      {icon}
      {label}
    </span>
    <span className="text-sm font-medium text-mentor-text">{value}</span>
  </div>
);

/**
 * Account details. The display name is editable through the existing PUT /auth/profile endpoint (QA-BL-390);
 * the email is shown read-only here, because changing it resets verification and needs its own flow.
 */
const ProfilePage: React.FC = () => {
  const { user, token, refreshUser } = useAuth();
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [nameError, setNameError] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);

  const startEditingName = () => {
    setNameDraft(user?.name ?? '');
    setNameError('');
    setNameSaved(false);
    setEditingName(true);
  };

  const cancelEditingName = () => {
    setEditingName(false);
    setNameError('');
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const invalid = validateProfileName(nameDraft);
    if (invalid) {
      setNameError(invalid);
      return;
    }
    const name = nameDraft.trim();
    if (name === user?.name) {
      setEditingName(false);
      return;
    }
    setSavingName(true);
    setNameError('');
    try {
      await axios.put(`${API_BASE_URL}/auth/profile`, { name }, { headers: { Authorization: `Bearer ${token}` } });
      await refreshUser();
      setEditingName(false);
      setNameSaved(true);
    } catch (err) {
      setNameError(getApiErrorMessage(err, 'Failed to update your name. Please try again.'));
    } finally {
      setSavingName(false);
    }
  };

  return (
    <AuthenticatedLayout>
      <div className="page-container py-8">
        <div className="max-w-3xl">
          <div className="page-header">
            <h1 className="page-title">Profile</h1>
            <p className="page-subtitle">Your account details.</p>
          </div>

          {/* Header card */}
          <div className="card flex items-center gap-4 mb-6">
            <div className="w-16 h-16 rounded-full bg-primary-600 text-white flex items-center justify-center text-xl font-semibold shrink-0">
              {user ? getInitials(user.name) : 'U'}
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-mentor-text truncate">{user?.name}</h2>
              <p className="text-sm text-mentor-text-secondary truncate">{user?.email}</p>
              <span className="badge badge-info mt-2 capitalize">{user?.role}</span>
            </div>
          </div>

          {/* Personal Information */}
          <div className="card mb-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="section-title">Personal Information</h3>
              {!editingName && (
                <button type="button" onClick={startEditingName} disabled={!user} className="btn btn-secondary">
                  Edit name
                </button>
              )}
            </div>
            {nameSaved && !editingName && (
              <p role="status" className="text-sm text-mentor-success mb-2">
                Name updated.
              </p>
            )}
            {editingName ? (
              <form onSubmit={handleSaveName} noValidate className="space-y-3 py-3 border-b border-mentor-border">
                {nameError && (
                  <p role="alert" className="text-sm text-mentor-error">
                    {nameError}
                  </p>
                )}
                <div>
                  <label htmlFor="profile-name" className="label mb-1 block">
                    Name
                  </label>
                  <input
                    id="profile-name"
                    type="text"
                    autoComplete="name"
                    required
                    maxLength={PROFILE_NAME_MAX_LENGTH}
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    aria-invalid={nameError ? true : undefined}
                    className="input w-full"
                  />
                </div>
                <div className="flex gap-2">
                  <button type="submit" disabled={savingName} className="btn btn-primary">
                    {savingName ? 'Saving...' : 'Save name'}
                  </button>
                  <button type="button" onClick={cancelEditingName} disabled={savingName} className="btn btn-secondary">
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <ProfileInfoRow label="Name" value={user?.name || '—'} />
            )}
            <ProfileInfoRow label="Email" value={user?.email || '—'} icon={<Mail size={14} />} />
            <ProfileInfoRow
              label="Role"
              value={user?.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : '—'}
              icon={<BadgeCheck size={14} />}
            />
          </div>

          {/* Interview Activity — only from real user.stats */}
          {user?.stats && (
            <div className="card">
              <div className="flex items-center gap-2 mb-4">
                <BarChart3 size={18} className="text-primary-600" />
                <h3 className="section-title">Interview Activity</h3>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="stat-tile">
                  <p className="stat-tile-value">{user.stats.totalInterviews}</p>
                  <p className="stat-tile-label">Total Interviews</p>
                </div>
                <div className="stat-tile">
                  <p className="stat-tile-value">{user.stats.averageScore.toFixed(1)}</p>
                  <p className="stat-tile-label">Average Score</p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </AuthenticatedLayout>
  );
};

export default ProfilePage;
