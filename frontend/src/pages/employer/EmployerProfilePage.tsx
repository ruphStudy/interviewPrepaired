import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import { useOrganization } from '../../contexts/OrganizationContext';
import { useRouteOrganization } from '../../hooks/useRouteOrganization';
import employerApi, { CompanyProfile, CompanyProfileUpdatePayload, COMPANY_SIZES } from '../../api/employerApi';
import { AlertCircle, Loader2, Archive, CheckCircle2, Pencil } from 'lucide-react';
import { isOrganizationReadOnly, organizationReadOnlyLabel } from '../../utils/organizationReadOnly';

const EMPTY_PROFILE: CompanyProfile = {};

const TEXT_FIELDS = [
  'industry',
  'officialName',
  'companyCode',
  'description',
  'website',
  'careersUrl',
  'headquarters',
  'linkedinUrl',
  'hiringEmail',
  'hiringPhone',
] as const;

/**
 * Edit payload (QA-5). The PUT only changes the fields it names, so a field the user CLEARED (it had a value in the
 * loaded profile and is now blank) is sent with an explicit clear value: '' for text, URL and email fields
 * (QA-BL-159 / QA-BL-280) and `null` for the optional Company Size selection and Established Year number. The
 * backend stores both as unset. Fields with a value are sent as before; fields that were and still are blank are
 * left out.
 */
function companyProfileToUpdatePayload(form: CompanyProfile, original: CompanyProfile): CompanyProfileUpdatePayload {
  const payload: CompanyProfileUpdatePayload = {};
  for (const key of TEXT_FIELDS) {
    const value = (form[key] ?? '').trim();
    if (value !== '') payload[key] = value;
    else if (original[key]) payload[key] = '';
  }
  if (form.companySize) payload.companySize = form.companySize;
  else if (original.companySize) payload.companySize = null;
  const year = form.establishedYear;
  if (typeof year === 'number' && !Number.isNaN(year)) payload.establishedYear = year;
  else if (original.establishedYear != null) payload.establishedYear = null;
  return payload;
}

/**
 * Employer Profile (16A) — company/hiring-specific metadata, distinct from
 * the generic Organization Profile page (tenant name/slug/type/status,
 * which stays untouched and still applies to companies too). Institute
 * profile fields/API/UI are completely unaffected by this page.
 */
const EmployerProfilePage: React.FC = () => {
  const { organizationId } = useParams<{ organizationId: string }>();
  const navigate = useNavigate();
  const {
    activeOrganization,
    error: contextError,
    hasPermission,
  } = useOrganization();

  const [profile, setProfile] = useState<CompanyProfile>(EMPTY_PROFILE);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [form, setForm] = useState<CompanyProfile>(EMPTY_PROFILE);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // QA-BL-167: one shared rule for "is the URL organization active, loading or unavailable".
  const { isSyncing, isLoading: isOrganizationLoading, isUnavailable: isOrganizationUnavailable } = useRouteOrganization(organizationId);
  const canEdit = hasPermission('organization:update') && !isOrganizationReadOnly(activeOrganization?.status);

  const fetchProfile = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await employerApi.getCompanyProfile(organizationId);
      setProfile(response.data.profile);
      setForm(response.data.profile);
    } catch (err: any) {
      setLoadError(err.message || 'Failed to load company profile');
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company') fetchProfile();
  }, [isSyncing, activeOrganization, fetchProfile]);

  const handleSave = async () => {
    if (!organizationId) return;
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const response = await employerApi.updateCompanyProfile(organizationId, companyProfileToUpdatePayload(form, profile));
      setProfile(response.data.profile);
      setForm(response.data.profile);
      setIsEditing(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err: any) {
      setSaveError(err.message || 'Failed to update company profile');
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    setForm(profile);
    setSaveError(null);
    setIsEditing(false);
  };

  const field = (key: keyof CompanyProfile, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const numberField = (key: keyof CompanyProfile, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value === '' ? undefined : Number(value) }));
  };

  if (isOrganizationLoading) {
    return (
      <AuthenticatedLayout>
        <div className="flex items-center justify-center" style={{ minHeight: 'calc(100vh - 64px)' }}>
          <div className="text-center">
            <Loader2 className="w-9 h-9 text-primary-600 animate-spin mx-auto mb-4" />
            <p className="text-mentor-text-secondary text-sm font-medium">Loading organization...</p>
          </div>
        </div>
      </AuthenticatedLayout>
    );
  }

  if (contextError || !activeOrganization || isOrganizationUnavailable) {
    return (
      <AuthenticatedLayout>
        <div className="flex items-center justify-center p-4" style={{ minHeight: 'calc(100vh - 64px)' }}>
          <div className="card max-w-md w-full text-center">
            <AlertCircle className="w-12 h-12 text-mentor-error mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Couldn't load organization</h2>
            <p className="text-sm text-mentor-text-secondary mb-6">
              {contextError || "You don't have access to this organization, or it no longer exists."}
            </p>
            <button onClick={() => navigate('/dashboard')} className="btn btn-primary">
              Back to Dashboard
            </button>
          </div>
        </div>
      </AuthenticatedLayout>
    );
  }

  if (activeOrganization.type !== 'company') {
    return (
      <AuthenticatedLayout>
        <main className="page-container py-8">
          <div className="card max-w-md mx-auto text-center">
            <AlertCircle className="w-12 h-12 text-mentor-warning mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Not available</h2>
            <p className="text-sm text-mentor-text-secondary">
              The employer profile is only available for company organizations.
            </p>
          </div>
        </main>
      </AuthenticatedLayout>
    );
  }

  return (
    <AuthenticatedLayout>
      <main className="page-container py-8 max-w-3xl">
        <div className="page-header flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="page-title">Employer Profile</h1>
            <p className="page-subtitle">Company and hiring information for {activeOrganization.name}.</p>
          </div>
          {canEdit && !isEditing && !loading && (
            <button onClick={() => setIsEditing(true)} className="btn btn-secondary shrink-0">
              <Pencil size={16} />
              Edit
            </button>
          )}
        </div>

        {isOrganizationReadOnly(activeOrganization.status) && (
          <div className="flex items-start gap-2.5 bg-amber-50 dark:bg-future-warning/10 border border-amber-200 dark:border-future-warning/20 rounded-lg p-4 mb-6">
            <Archive size={18} className="text-mentor-warning mt-0.5 shrink-0" />
            <p className="text-sm text-amber-800 dark:text-future-warning">
              This organization is {organizationReadOnlyLabel(activeOrganization.status)}. Its employer profile is read-only.
            </p>
          </div>
        )}

        <div className="card">
          {loading ? (
            <div className="p-10 text-center">
              <Loader2 className="w-8 h-8 text-primary-600 animate-spin mx-auto mb-3" />
              <p className="text-mentor-text-muted text-sm">Loading profile...</p>
            </div>
          ) : loadError ? (
            <div className="p-10 text-center">
              <AlertCircle className="w-12 h-12 text-mentor-error mx-auto mb-4" />
              <h3 className="section-title mb-1.5">Couldn't load employer profile</h3>
              <p className="text-sm text-mentor-text-secondary mb-5">{loadError}</p>
              <button onClick={fetchProfile} className="btn btn-primary">
                Try Again
              </button>
            </div>
          ) : (
            <>
              {saveError && (
                <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-5">
                  <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                  <p className="text-sm text-mentor-error">{saveError}</p>
                </div>
              )}
              {saved && (
                <div className="flex items-start gap-2 bg-mentor-mint dark:bg-future-success/10 border border-emerald-200 dark:border-future-success/20 rounded-lg p-3 mb-5">
                  <CheckCircle2 size={16} className="text-mentor-success mt-0.5 shrink-0" />
                  <p className="text-sm text-mentor-success">Employer profile saved.</p>
                </div>
              )}

              {isEditing ? (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="employer-profile-official-name" className="label">Official Name</label>
                      <input id="employer-profile-official-name"
                        type="text"
                        value={form.officialName || ''}
                        onChange={(e) => field('officialName', e.target.value)}
                        className="input"
                        maxLength={200}
                      />
                    </div>
                    <div>
                      <label htmlFor="employer-profile-company-code" className="label">Company Code</label>
                      <input id="employer-profile-company-code"
                        type="text"
                        value={form.companyCode || ''}
                        onChange={(e) => field('companyCode', e.target.value)}
                        className="input"
                        maxLength={50}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="employer-profile-industry" className="label">Industry</label>
                      <input id="employer-profile-industry"
                        type="text"
                        value={form.industry || ''}
                        onChange={(e) => field('industry', e.target.value)}
                        className="input"
                        maxLength={120}
                      />
                    </div>
                    <div>
                      <label htmlFor="employer-profile-company-size" className="label">Company Size</label>
                      <select id="employer-profile-company-size" value={form.companySize || ''} onChange={(e) => field('companySize', e.target.value)} className="input">
                        <option value="">Select size</option>
                        {COMPANY_SIZES.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="employer-profile-established-year" className="label">Established Year</label>
                      <input id="employer-profile-established-year"
                        type="number"
                        value={form.establishedYear ?? ''}
                        onChange={(e) => numberField('establishedYear', e.target.value)}
                        className="input"
                      />
                    </div>
                    <div>
                      <label htmlFor="employer-profile-headquarters" className="label">Headquarters</label>
                      <input id="employer-profile-headquarters"
                        type="text"
                        value={form.headquarters || ''}
                        onChange={(e) => field('headquarters', e.target.value)}
                        className="input"
                        maxLength={200}
                        placeholder="e.g. Bengaluru, India"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="employer-profile-description" className="label">Description</label>
                    <textarea id="employer-profile-description"
                      value={form.description || ''}
                      onChange={(e) => field('description', e.target.value)}
                      className="input"
                      rows={3}
                      maxLength={1500}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="employer-profile-website" className="label">Website</label>
                      <input id="employer-profile-website"
                        type="text"
                        value={form.website || ''}
                        onChange={(e) => field('website', e.target.value)}
                        className="input"
                        maxLength={300}
                        placeholder="https://example.com"
                      />
                    </div>
                    <div>
                      <label htmlFor="employer-profile-careers-url" className="label">Careers Page</label>
                      <input id="employer-profile-careers-url"
                        type="text"
                        value={form.careersUrl || ''}
                        onChange={(e) => field('careersUrl', e.target.value)}
                        className="input"
                        maxLength={300}
                        placeholder="https://example.com/careers"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="employer-profile-linkedin-url" className="label">LinkedIn URL</label>
                    <input id="employer-profile-linkedin-url"
                      type="text"
                      value={form.linkedinUrl || ''}
                      onChange={(e) => field('linkedinUrl', e.target.value)}
                      className="input"
                      maxLength={300}
                      placeholder="https://linkedin.com/company/example"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="employer-profile-hiring-email" className="label">Hiring Email</label>
                      <input id="employer-profile-hiring-email"
                        type="email"
                        value={form.hiringEmail || ''}
                        onChange={(e) => field('hiringEmail', e.target.value)}
                        className="input"
                        maxLength={254}
                      />
                    </div>
                    <div>
                      <label htmlFor="employer-profile-hiring-phone" className="label">Hiring Phone</label>
                      <input id="employer-profile-hiring-phone"
                        type="text"
                        value={form.hiringPhone || ''}
                        onChange={(e) => field('hiringPhone', e.target.value)}
                        className="input"
                        maxLength={30}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-3 pt-2">
                    <button onClick={handleSave} disabled={saving} className="btn btn-primary">
                      {saving ? 'Saving...' : 'Save Changes'}
                    </button>
                    <button onClick={handleCancel} disabled={saving} className="btn btn-secondary">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Official Name</dt>
                    <dd className="text-sm text-mentor-text">{profile.officialName || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Company Code</dt>
                    <dd className="text-sm text-mentor-text">{profile.companyCode || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Industry</dt>
                    <dd className="text-sm text-mentor-text">{profile.industry || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Company Size</dt>
                    <dd className="text-sm text-mentor-text">
                      {COMPANY_SIZES.find((s) => s.value === profile.companySize)?.label || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Established Year</dt>
                    <dd className="text-sm text-mentor-text">{profile.establishedYear ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Headquarters</dt>
                    <dd className="text-sm text-mentor-text">{profile.headquarters || '—'}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Description</dt>
                    <dd className="text-sm text-mentor-text">{profile.description || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Website</dt>
                    <dd className="text-sm text-mentor-text break-all">{profile.website || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Careers Page</dt>
                    <dd className="text-sm text-mentor-text break-all">{profile.careersUrl || '—'}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">LinkedIn</dt>
                    <dd className="text-sm text-mentor-text break-all">{profile.linkedinUrl || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Hiring Email</dt>
                    <dd className="text-sm text-mentor-text break-all">{profile.hiringEmail || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Hiring Phone</dt>
                    <dd className="text-sm text-mentor-text">{profile.hiringPhone || '—'}</dd>
                  </div>
                </dl>
              )}
            </>
          )}
        </div>
      </main>
    </AuthenticatedLayout>
  );
};

export default EmployerProfilePage;
