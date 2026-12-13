// Reviewed, inert manifest for the synthetic V1 acceptance fixture.
// This module never connects to a database or installs anything.
module.exports = Object.freeze({
  compatibilitySql: Object.freeze([
    'supabase/sql/internal-assignment-compatibility.sql'
  ]),
  baseMigrations: Object.freeze([
    '20260928174000_s2t_access_control.sql',
    '20260928185000_vehicle_qr_tokens.sql',
    '202609300001_add_bolt_integration_ids.sql',
    '20261007193000_add_platform_activity.sql'
  ]),
  reviewedSql: Object.freeze([
    'docs/review-proposals/documents-driver-read-policy.sql',
    'supabase/sql/document-drive-id-uniqueness.sql',
    'supabase/sql/document-atomic-save.sql',
    'supabase/sql/vehicle-shift-register.sql',
    'supabase/sql/vehicle-shift-declared-odometer.sql',
    'supabase/sql/native-driver-shifts.sql',
    'supabase/sql/native-shift-access.sql',
    'supabase/sql/vehicle-acquisitions.sql',
    'supabase/sql/vehicle-sales.sql',
    'supabase/sql/vehicle-transaction-check.sql',
    'supabase/sql/vehicle-maintenance-rules.sql',
    'supabase/sql/vehicle-manual-odometer.sql',
    'supabase/sql/preserve-bolt-trip-history.sql',
    'supabase/sql/internal-bolt-catalogue-gap.sql'
  ]),
  candidateMigrations: Object.freeze([
    '20261204170000_internal_fleet_lifecycle.sql',
    '20261209100000_internal_vehicle_read_boundary.sql',
    '20261209110000_internal_bolt_assignment_rpc.sql',
    '20261209120000_internal_bolt_atomic_apply.sql',
    '20261209130000_internal_bolt_operation_gate.sql',
    '20261209140000_internal_bolt_operation_recovery.sql',
    '20261209150000_internal_bolt_unreserved_recovery.sql',
    '20261209160000_internal_bolt_private_apply.sql',
    '20261210143000_internal_uber_trip_identity_guard.sql',
    '20261210150000_internal_uber_trip_preflight.sql',
    '20261210160000_internal_platform_read_boundary.sql',
    '20261210170000_internal_active_admin_boundary.sql',
    '20261210180000_internal_shift_admin_boundary.sql',
    '20261212190000_internal_document_upload_reservations.sql',
    '20261212200000_internal_drive_folder_reservations.sql',
    '20261213020847_internal_document_viewer_read_boundary.sql'
  ])
});

