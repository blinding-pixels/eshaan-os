import { useMemo, useState } from 'react';
import { DataTable } from '../components/layout/DataTable';
import { Panel } from '../components/layout/Panel';
import { nowIso, mockStudents } from '../data/mockData';
import { useActivity } from '../context/ActivityContext';
import { generateAndSendInvoice, sendLessonUpdateEmail } from '../services/lessonsService';
import type { StudentProfile } from '../types/domain';

interface LessonNote {
  id: string;
  studentId: string;
  body: string;
  createdAt: string;
}

export const LessonsStudioPanel = () => {
  const { addEvent } = useActivity();
  const [selectedStudentId, setSelectedStudentId] = useState(mockStudents[0]?.id ?? '');
  const [lessonNote, setLessonNote] = useState('Focus next lesson on timing + dynamics.');
  const [notes, setNotes] = useState<LessonNote[]>([]);
  const [status, setStatus] = useState('Idle');
  const selectedStudent = useMemo(
    () => mockStudents.find((student) => student.id === selectedStudentId),
    [selectedStudentId],
  );

  const visibleNotes = notes.filter((note) => note.studentId === selectedStudentId);

  const onAddNote = () => {
    if (!selectedStudent || !lessonNote.trim()) {
      setStatus('Add a note before saving.');
      return;
    }

    const nextNote: LessonNote = {
      id: `lesson-note-${Date.now()}`,
      studentId: selectedStudent.id,
      body: lessonNote.trim(),
      createdAt: nowIso(),
    };

    setNotes((existing) => [nextNote, ...existing]);
    setLessonNote('');
    setStatus('Workflow complete');
    addEvent({ category: 'lesson', message: `Lesson note saved for ${selectedStudent.name}` });
  };

  const onEmail = async () => {
    if (!selectedStudent) {
      return;
    }

    const result = await sendLessonUpdateEmail(selectedStudent.parentEmail, selectedStudent.name);
    if (result.blockedReason || result.error) {
      setStatus(result.blockedReason || result.error || 'Unable to send lesson update');
      return;
    }

    setStatus('Workflow complete');
    addEvent({ category: 'lesson', message: `Lesson email sent for ${selectedStudent.name}` });
  };

  const onInvoice = async () => {
    if (!selectedStudent) {
      return;
    }

    const result = await generateAndSendInvoice(selectedStudent.name);
    if (result.blockedReason || result.error || !result.data) {
      setStatus(result.blockedReason || result.error || 'Unable to generate invoice');
      return;
    }

    setStatus(`Workflow complete: ${result.data.invoiceNumber}`);
    addEvent({
      category: 'lesson',
      message: `Invoice ${result.data.invoiceNumber} generated for ${selectedStudent.name}`,
    });
  };

  return (
    <Panel
      title="Lessons Studio"
      description="Phase 8: student profiles, lesson notes, profile emailing, invoice generation, and status tracking."
    >
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {status}
      </p>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex min-w-72 flex-1 flex-col gap-1">
          <label className="text-sm font-semibold text-primary" htmlFor="student-select">
            Active Student
          </label>
          <select
            id="student-select"
            value={selectedStudentId}
            onChange={(event) => setSelectedStudentId(event.target.value)}
            className="rounded-panel border border-border-muted bg-surface px-3 py-2"
          >
            {mockStudents.map((student) => (
              <option key={student.id} value={student.id}>
                {student.name}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={onEmail}
          className="rounded-panel border border-border-muted px-3 py-2 text-sm font-semibold text-primary"
        >
          Email from Profile
        </button>

        <button
          type="button"
          onClick={onInvoice}
          className="rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
        >
          Generate + Send Invoice
        </button>
      </div>

      <div className="mb-4 rounded-panel border border-border-muted bg-surface p-3">
        <label className="text-sm font-semibold text-primary" htmlFor="lesson-note-input">
          Lesson Note
        </label>
        <textarea
          id="lesson-note-input"
          value={lessonNote}
          onChange={(event) => setLessonNote(event.target.value)}
          rows={3}
          className="mt-1 w-full rounded-panel border border-border-muted bg-surface px-3 py-2"
        />
        <button
          type="button"
          onClick={onAddNote}
          className="mt-3 rounded-panel bg-primary px-3 py-2 text-sm font-semibold text-on-primary"
        >
          Save Lesson Note
        </button>
      </div>

      <DataTable
        caption="Student profiles"
        columns={[
          { id: 'name', header: 'Student', render: (student: StudentProfile) => student.name },
          { id: 'instrument', header: 'Instrument', render: (student: StudentProfile) => student.instrument },
          { id: 'email', header: 'Contact', render: (student: StudentProfile) => student.parentEmail },
          { id: 'status', header: 'Status', render: (student: StudentProfile) => student.lessonStatus },
        ]}
        rows={mockStudents}
        rowKey={(student) => student.id}
      />

      <div className="mt-4">
        <DataTable
          caption="Lesson notes"
          columns={[
            { id: 'createdAt', header: 'Created', render: (note: LessonNote) => note.createdAt },
            { id: 'body', header: 'Note', render: (note: LessonNote) => note.body },
          ]}
          rows={visibleNotes}
          rowKey={(note) => note.id}
        />
      </div>
    </Panel>
  );
};
