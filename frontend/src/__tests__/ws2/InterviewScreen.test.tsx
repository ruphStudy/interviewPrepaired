import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { currentLocation } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import { unhandledApiCalls } from '../../test/server';
import {
  INTERVIEW_ID,
  answerResponse,
  captureTelemetry,
  holdSpeech,
  installSpeechRecognition,
  instantSpeech,
  session,
  startedInterview,
  uninstallSpeechRecognition,
} from './helpers';
import { renderInterviewRoom } from './renderInterviewRoom';
import type { ConversationPresentationPlan, SubmitAnswerRequest } from '../../api/interviewApi';

afterEach(() => {
  uninstallSpeechRecognition();
});

const chip = () => screen.getByRole('status');
const avatarLabel = () => (screen.getByText('AI Interviewer').nextElementSibling as HTMLElement).textContent;
const progress = () => screen.getByRole('progressbar', { name: 'Interview progress' });
const answerBox = () => screen.getByRole('textbox', { name: 'Your answer' });

function sessionBackend(data = session()) {
  const calls: string[] = [];
  server.use(
    http.get(`${API}/interview/:id/session`, ({ params }) => {
      calls.push(String(params.id));
      return ok(data);
    })
  );
  return calls;
}

function answerBackend(...responses: Array<() => Response>) {
  const bodies: SubmitAnswerRequest[] = [];
  server.use(
    http.post(`${API}/interview/answer`, async ({ request }) => {
      bodies.push((await request.json()) as SubmitAnswerRequest);
      const respond = responses[Math.min(bodies.length - 1, responses.length - 1)];
      return respond();
    })
  );
  return bodies;
}

const plan = (overrides: Partial<ConversationPresentationPlan> = {}): ConversationPresentationPlan => ({
  presentationType: 'acknowledge_then_ask',
  acknowledgementText: 'Thanks, that is a clear start.',
  spokenQuestionText: 'Now, how does useEffect cleanup work?',
  prePauseMs: 0,
  betweenPauseMs: 0,
  avatarStateHint: 'ASKING_QUESTION',
  silenceOnly: false,
  ...overrides,
});

/** Fresh interview from setup (router state), started, answered by typing. */
async function startFresh(interview = startedInterview()) {
  const view = renderInterviewRoom({ state: { interview } });
  await view.user.click(screen.getByRole('button', { name: /start interview/i }));
  await screen.findByRole('textbox', { name: 'Your answer' });
  return view;
}

describe('InterviewScreen — loading and resuming a session', () => {
  it('[TC-FE-IV-049] resumes an in-progress session from the API: topic, level, question number and progress, still in the Ready state', async () => {
    instantSpeech();
    const calls = sessionBackend();
    renderInterviewRoom();
    expect(await screen.findByRole('heading', { name: 'Node.js Interview' })).toBeInTheDocument();
    expect(screen.getByText('Intermediate Level')).toBeInTheDocument();
    expect(screen.getByText('Question 2 of 3')).toBeInTheDocument();
    expect(progress()).toHaveAttribute('aria-valuenow', '67');
    expect(chip()).toHaveTextContent('Ready');
    expect(screen.getByText(/ask 3 questions/)).toBeInTheDocument();
    expect(screen.queryByText('Explain the Node.js event loop.')).not.toBeInTheDocument();
    expect(calls).toEqual([INTERVIEW_ID]);
  });

  it('[TC-FE-IV-050] shows a loading state until the session arrives', async () => {
    let release: () => void = () => undefined;
    let received = false;
    server.use(
      http.get(`${API}/interview/:id/session`, async () => {
        received = true;
        await new Promise<void>((r) => (release = r));
        return ok(session());
      })
    );
    renderInterviewRoom();
    expect(screen.getByText('Loading interview...')).toBeInTheDocument();
    await waitFor(() => expect(received).toBe(true));
    release();
    expect(await screen.findByRole('heading', { name: 'Node.js Interview' })).toBeInTheDocument();
  });

  it('[TC-FE-IV-051] a completed or evaluated session redirects to its report instead of reopening the room', async () => {
    sessionBackend(session({ status: 'evaluated', resumable: false, reportAvailable: true, currentQuestion: null }));
    renderInterviewRoom();
    await waitFor(() => expect(currentLocation()).toBe(`/report/${INTERVIEW_ID}`));
  });

  it('[TC-FE-IV-052] a non-resumable session shows a recovery message with a link to Interview History', async () => {
    sessionBackend(session({ status: 'abandoned', resumable: false }));
    const { user } = renderInterviewRoom();
    expect(await screen.findByText('Unable to load interview')).toBeInTheDocument();
    expect(screen.getByText('This interview session cannot be resumed. Please start a new interview.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Interview History' }));
    expect(currentLocation()).toBe('/history');
  });

  it('[TC-FE-IV-053] a resumable session without a current question is also treated as not resumable', async () => {
    sessionBackend(session({ currentQuestion: null }));
    renderInterviewRoom();
    expect(await screen.findByText('This interview session cannot be resumed. Please start a new interview.')).toBeInTheDocument();
  });

  it("[TC-FE-IV-054] another user's or a missing interview (404) shows the server message", async () => {
    server.use(http.get(`${API}/interview/:id/session`, () => fail(404, 'Interview not found')));
    renderInterviewRoom();
    expect(await screen.findByText('Unable to load interview')).toBeInTheDocument();
    expect(screen.getByText('Interview not found')).toBeInTheDocument();
  });

  it('[TC-FE-IV-055] a fresh interview handed over by setup is used directly, without a session request', async () => {
    instantSpeech();
    const calls = sessionBackend();
    renderInterviewRoom({ state: { interview: startedInterview({ topic: 'React', totalQuestions: 4 }) } });
    expect(screen.getByRole('heading', { name: 'React Interview' })).toBeInTheDocument();
    expect(screen.getByText('Question 1 of 4')).toBeInTheDocument();
    expect(progress()).toHaveAttribute('aria-valuenow', '25');
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([]);
    expect(unhandledApiCalls()).toEqual([]);
  });
});

describe('InterviewScreen — interview lifecycle with typed answers (no speech recognition)', () => {
  it('[TC-FE-IV-056] Start speaks the greeting then the question, and the status chip follows Welcoming -> Asking -> Waiting', async () => {
    const tts = holdSpeech();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview({ topic: 'React' }) } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));

    expect(chip()).toHaveTextContent('Welcoming you');
    expect(screen.getByText('Your interviewer is getting started...')).toBeInTheDocument();
    expect(avatarLabel()).toBe('Speaking');
    for (let i = 0; i < 4; i += 1) await act(async () => void tts.finishNext());
    expect(tts.spoken).toEqual([
      'Welcome to the React interview.',
      'I will ask you a series of questions.',
      'Please click Start Answer button after each question to record your response.',
      "Let's begin.",
      'What is a React hook?',
    ]);
    expect(chip()).toHaveTextContent('Asking question');
    expect(screen.getByText('What is a React hook?')).toBeInTheDocument();
    expect(screen.getByText('Interviewer is speaking')).toBeInTheDocument();
    await act(async () => void tts.finishNext());
    expect(chip()).toHaveTextContent('Waiting for your answer');
    expect(answerBox()).toBeInTheDocument();
  });

  it('[TC-FE-IV-057] without speech recognition the typed answer opens automatically with an explanatory notice and no microphone toggle', async () => {
    instantSpeech();
    await startFresh();
    expect(screen.getByRole('alert')).toHaveTextContent('Speech recognition is not supported in this browser. You can type your answer instead.');
    expect(screen.queryByRole('button', { name: /use microphone/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /start answer/i })).not.toBeInTheDocument();
    expect(answerBox()).toHaveAttribute('maxLength', '5000');
  });

  it('[TC-FE-IV-058] Submit is blocked for answers shorter than 3 non-space characters (boundary) and counts characters', async () => {
    instantSpeech();
    const { user } = await startFresh();
    const submit = screen.getByRole('button', { name: 'Submit Answer' });
    expect(submit).toBeDisabled();
    await user.type(answerBox(), '  ab  ');
    expect(submit).toBeDisabled();
    expect(screen.getByText('6/5000')).toBeInTheDocument();
    await user.clear(answerBox());
    await user.type(answerBox(), 'abc');
    expect(submit).toBeEnabled();
  });

  it('[TC-FE-IV-059] a typed answer is submitted trimmed with question number and zero duration, then the next question appears', async () => {
    instantSpeech();
    const bodies = answerBackend(() => ok(answerResponse()));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), '  Hooks let function components use state.  ');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));

    expect(await screen.findByText('How does useEffect cleanup work?')).toBeInTheDocument();
    expect(bodies).toEqual([{ interviewId: INTERVIEW_ID, answer: 'Hooks let function components use state.', duration: 0, questionNumber: 1 }]);
    expect(screen.getAllByText('Question 2 of 2').length).toBeGreaterThan(0);
    expect(progress()).toHaveAttribute('aria-valuenow', '100');
    await waitFor(() => expect(answerBox()).toHaveValue(''));
  });

  it('[TC-FE-IV-060] without a presentation plan the fallback "Thank you" and transition phrases are spoken before the next question', async () => {
    const tts = instantSpeech();
    answerBackend(() => ok(answerResponse()));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await screen.findByText('How does useEffect cleanup work?');
    await waitFor(() => expect(tts.texts().slice(-3)).toEqual(['Thank you.', "Let's move to the next question.", 'How does useEffect cleanup work?']));
  });

  it('[TC-FE-IV-061] a presentation plan is spoken as acknowledgement then spoken question, using the bounded voice presets', async () => {
    const tts = instantSpeech();
    answerBackend(() => ok(answerResponse({ presentation: plan() })));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await screen.findByText('How does useEffect cleanup work?');
    await waitFor(() => expect(tts.texts().slice(-2)).toEqual(['Thanks, that is a clear start.', 'Now, how does useEffect cleanup work?']));
    const ack = tts.spoken.find((s) => s.text === 'Thanks, that is a clear start.');
    expect(ack?.options).toEqual({ rate: 1, pitch: 1 });
    expect(tts.texts()).not.toContain('Thank you.');
  });

  it('[TC-FE-IV-062] a silence-only plan goes straight to the question with no lead-in', async () => {
    const tts = instantSpeech();
    answerBackend(() => ok(answerResponse({ presentation: plan({ silenceOnly: true }) })));
    captureTelemetry();
    const { user } = await startFresh();
    const before = tts.texts().length;
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await screen.findByText('How does useEffect cleanup work?');
    await waitFor(() => expect(tts.texts().slice(before)).toEqual(['Now, how does useEffect cleanup work?']));
  });

  it('[TC-FE-IV-063] while the answer is being reviewed the chip, avatar and control area show the processing state', async () => {
    instantSpeech();
    let release: () => void = () => undefined;
    server.use(
      http.post(`${API}/interview/answer`, async () => {
        await new Promise<void>((r) => (release = r));
        return ok(answerResponse());
      })
    );
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByText('Reviewing your answer...')).toBeInTheDocument();
    expect(chip()).toHaveTextContent('Reviewing your answer');
    expect(avatarLabel()).toBe('Listening');
    expect(screen.queryByRole('button', { name: 'Submit Answer' })).not.toBeInTheDocument();
    release();
    expect(await screen.findByText('How does useEffect cleanup work?')).toBeInTheDocument();
  });

  it('[TC-FE-IV-064] completing the last question shows the completion state, speaks the closing and opens the report', async () => {
    const tts = instantSpeech();
    answerBackend(() => ok(answerResponse({ interview: { isCompleted: true, status: 'completed', currentQuestion: 1, totalQuestions: 1 }, nextQuestion: undefined })));
    const telemetry = captureTelemetry();
    const { user } = await startFresh(startedInterview({ totalQuestions: 1 }));
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));

    expect(await screen.findByRole('heading', { name: 'Interview complete' })).toBeInTheDocument();
    expect(screen.getByText('Opening your feedback...')).toBeInTheDocument();
    expect(chip()).toHaveTextContent('Interview complete');
    expect(tts.texts().slice(-3)).toEqual(['Thank you.', 'Congratulations! You have completed the interview.', 'Your report is now ready.']);
    await waitFor(() => expect(currentLocation()).toBe(`/report/${INTERVIEW_ID}`), { timeout: 3000 });
    const events = telemetry.events();
    expect(events.some((e) => e.eventType === 'ANSWER_ROUND_TRIP_MEASURED' && e.questionNumber === 1)).toBe(true);
    expect(JSON.stringify(events)).not.toContain('A hook is a function.');
  });

  it('[TC-FE-IV-065] a server closing sign-off replaces the fallback closing phrases', async () => {
    const tts = instantSpeech();
    answerBackend(() =>
      ok(answerResponse({ interview: { isCompleted: true, status: 'completed' }, nextQuestion: undefined, presentation: plan({ presentationType: 'closing', spokenQuestionText: 'That wraps up our session. Well done.' }) }))
    );
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await screen.findByRole('heading', { name: 'Interview complete' });
    expect(tts.texts().slice(-1)).toEqual(['That wraps up our session. Well done.']);
    expect(tts.texts()).not.toContain('Congratulations! You have completed the interview.');
  });

  it('[TC-FE-IV-066] a failed submit keeps the typed answer, shows the error, and a retry succeeds', async () => {
    instantSpeech();
    const bodies = answerBackend(() => fail(500, 'Evaluation service is unavailable. Please try again.'), () => ok(answerResponse()));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'My careful answer');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Evaluation service is unavailable. Please try again.');
    expect(answerBox()).toHaveValue('My careful answer');
    expect(chip()).toHaveTextContent('Waiting for your answer');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByText('How does useEffect cleanup work?')).toBeInTheDocument();
    expect(bodies.map((b) => b.answer)).toEqual(['My careful answer', 'My careful answer']);
    expect(bodies.map((b) => b.questionNumber)).toEqual([1, 1]);
  });

  it('[TC-FE-IV-067] a 429 on submit shows the rate-limit message and preserves the answer', async () => {
    instantSpeech();
    answerBackend(() => fail(429, 'You are answering too quickly. Please wait a moment.', 'RATE_LIMITED', { retryAfterSeconds: 10 }));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'Answer text here');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You are answering too quickly. Please wait a moment.');
    expect(answerBox()).toHaveValue('Answer text here');
  });

  it('[TC-FE-IV-068] a network failure on submit shows the connection message and preserves the answer', async () => {
    instantSpeech();
    server.use(http.post(`${API}/interview/answer`, () => Response.error()));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'Answer text here');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No response from server. Please check your connection.');
    expect(answerBox()).toHaveValue('Answer text here');
  });

  it('[TC-FE-IV-069] a transient 409 ANSWER_PROCESSING_IN_PROGRESS is retried automatically without showing an error', async () => {
    instantSpeech();
    const bodies = answerBackend(() => fail(409, 'Your previous answer is still being processed', 'ANSWER_PROCESSING_IN_PROGRESS'), () => ok(answerResponse()));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'Answer text here');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByText('How does useEffect cleanup work?', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    expect(screen.queryByText('Your previous answer is still being processed')).not.toBeInTheDocument();
  });

  it('[TC-FE-IV-070] the 409 retry is bounded: after three attempts the error is shown and the answer kept', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    instantSpeech();
    const bodies = answerBackend(() => fail(409, 'Your previous answer is still being processed', 'ANSWER_PROCESSING_IN_PROGRESS'));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'Answer text here');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    for (let i = 0; i < 3; i += 1) await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your previous answer is still being processed');
    expect(bodies).toHaveLength(3);
    expect(answerBox()).toHaveValue('Answer text here');
  });

  it('[TC-FE-IV-071] a response that is neither complete nor carries a next question asks the user to reload instead of advancing', async () => {
    instantSpeech();
    answerBackend(() => ok(answerResponse({ nextQuestion: undefined })));
    captureTelemetry();
    const { user } = await startFresh();
    await user.type(answerBox(), 'Answer text here');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your answer was saved, but the next question is not ready. Reload this interview to recover safely.');
    expect(screen.getByText('What is a React hook?')).toBeInTheDocument();
  });

  it('[TC-FE-IV-072] Exit asks for confirmation: cancelling stays, confirming opens Interview History', async () => {
    instantSpeech();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /exit interview/i }));
    expect(confirm).toHaveBeenCalledWith('Exit this interview? Your saved progress will remain in Interview History so you can resume later.');
    expect(currentLocation()).toBe(`/interview/${INTERVIEW_ID}`);
    await user.click(screen.getByRole('button', { name: /exit interview/i }));
    expect(currentLocation()).toBe('/history');
  });

  it('[TC-FE-IV-073] a resumed session asks its current question (no warm-up) and submits with that question number', async () => {
    instantSpeech();
    sessionBackend();
    const bodies = answerBackend(() => ok(answerResponse({ interview: { currentQuestion: 3, totalQuestions: 3 }, nextQuestion: { question: 'What is libuv?', expectedPoints: [], followUpTopics: [] } })));
    captureTelemetry();
    const { user } = renderInterviewRoom();
    await user.click(await screen.findByRole('button', { name: /start interview/i }));
    expect(await screen.findByText('Explain the Node.js event loop.')).toBeInTheDocument();
    await user.type(answerBox(), 'It runs callbacks in phases.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByText('What is libuv?')).toBeInTheDocument();
    expect(bodies[0].questionNumber).toBe(2);
  });
});

describe('InterviewScreen — warm-up turn', () => {
  it('[TC-FE-IV-074] a warm-up prompt is shown before question 1 and its answer goes only to the warm-up endpoint', async () => {
    instantSpeech();
    const warm: Array<{ id: string; body: unknown }> = [];
    server.use(
      http.post(`${API}/interview/:id/warmup-answer`, async ({ params, request }) => {
        warm.push({ id: String(params.id), body: await request.json() });
        return ok({ alreadyAnswered: false });
      })
    );
    const answers = answerBackend(() => ok(answerResponse()));
    const { user } = renderInterviewRoom({ state: { interview: startedInterview({ warmUpPrompt: 'Tell me a little about your current role.' }) } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));

    expect(await screen.findByText('Tell me a little about your current role.')).toBeInTheDocument();
    expect(screen.getByText('Before we begin')).toBeInTheDocument();
    expect(screen.getByText('Warm-up')).toBeInTheDocument();
    expect(progress()).toHaveAttribute('aria-valuenow', '0');
    await user.type(answerBox(), 'I build frontends.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));

    expect(await screen.findByText('What is a React hook?')).toBeInTheDocument();
    expect(warm).toEqual([{ id: INTERVIEW_ID, body: { answer: 'I build frontends.', duration: 0 } }]);
    expect(answers).toHaveLength(0);
    expect(answerBox()).toHaveValue('');
  });

  it('[TC-FE-IV-075] a failing warm-up submission is non-critical: the interview proceeds to question 1', async () => {
    instantSpeech();
    server.use(http.post(`${API}/interview/:id/warmup-answer`, () => fail(500, 'warm-up store failed')));
    const { user } = renderInterviewRoom({ state: { interview: startedInterview({ warmUpPrompt: 'How are you today?' }) } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await user.type(await screen.findByRole('textbox', { name: 'Your answer' }), 'Doing well.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByText('What is a React hook?')).toBeInTheDocument();
    expect(screen.queryByText('warm-up store failed')).not.toBeInTheDocument();
  });

  it('[TC-FE-IV-076] a server welcome greeting replaces the four fallback greeting phrases', async () => {
    const tts = instantSpeech();
    const { user } = renderInterviewRoom({
      state: { interview: startedInterview({ presentation: plan({ acknowledgementText: 'Hi, I am your interviewer for today.', spokenQuestionText: 'First, what is a React hook?' }) }) },
    });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await screen.findByRole('textbox', { name: 'Your answer' });
    expect(tts.texts()).toEqual(['Hi, I am your interviewer for today.', 'First, what is a React hook?']);
  });
});

describe('InterviewScreen — voice answers and speech-related states', () => {
  it('[TC-FE-VOICE-001] with recognition available the room offers Start Answer / Type Answer and labels the turn "Listening"', async () => {
    instantSpeech();
    installSpeechRecognition();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    expect(await screen.findByRole('button', { name: /start answer/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /type answer/i })).toBeEnabled();
    expect(chip()).toHaveTextContent('Listening');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TC-FE-VOICE-002] recording shows the live transcript, and Stop submits the transcript with duration and locally detected concepts', async () => {
    instantSpeech();
    const rec = installSpeechRecognition();
    const bodies = answerBackend(() => ok(answerResponse()));
    captureTelemetry();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await user.click(await screen.findByRole('button', { name: /start answer/i }));

    const recognition = rec.latest();
    expect(recognition.started).toBe(true);
    expect(recognition).toMatchObject({ continuous: true, interimResults: true, lang: 'en-IN' });
    expect(screen.getByText('Live transcript')).toBeInTheDocument();
    expect(avatarLabel()).toBe('Listening');
    act(() => recognition.say('I would put Redis', 'in front as a cache'));
    expect(screen.getByText('I would put Redis in front as a cache')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /stop answer/i }));
    await screen.findByText('How does useEffect cleanup work?');
    expect(recognition.started).toBe(false);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ interviewId: INTERVIEW_ID, answer: 'I would put Redis in front as a cache', questionNumber: 1 });
    expect(Number.isInteger(bodies[0].duration) && bodies[0].duration >= 0).toBe(true);
    expect([...(bodies[0].detectedConcepts ?? [])].sort()).toEqual(['caching', 'redis']);
  });

  it('[TC-FE-VOICE-003] microphone permission denied shows guidance and the user can fall back to typing', async () => {
    instantSpeech();
    const rec = installSpeechRecognition();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await user.click(await screen.findByRole('button', { name: /start answer/i }));
    act(() => rec.latest().fail('not-allowed'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Microphone permission is blocked or was dismissed. Allow microphone access or type your answer instead.');
    expect(screen.queryByRole('button', { name: /stop answer/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /type answer/i }));
    expect(answerBox()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /use microphone/i })).toBeInTheDocument();
  });

  it('[TC-FE-VOICE-004] if the microphone cannot start, the room switches to the typed answer with an error', async () => {
    instantSpeech();
    installSpeechRecognition();
    const { FakeRecognition } = await import('./helpers');
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    FakeRecognition.startThrows = true;
    await user.click(await screen.findByRole('button', { name: /start answer/i }));
    expect(answerBox()).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The microphone could not start. Please try again or type your answer instead.');
  });

  it('[TC-FE-VOICE-005] stopping with too little speech is rejected locally and nothing is submitted', async () => {
    instantSpeech();
    const rec = installSpeechRecognition();
    const bodies = answerBackend(() => ok(answerResponse()));
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await user.click(await screen.findByRole('button', { name: /start answer/i }));
    act(() => rec.latest().say('ok'));
    await user.click(screen.getByRole('button', { name: /stop answer/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We did not capture enough of your answer. Please try again or type it instead.');
    expect(bodies).toHaveLength(0);
    expect(screen.getByRole('button', { name: /start answer/i })).toBeInTheDocument();
  });

  it('[TC-FE-VOICE-006] Type Answer then Use Microphone toggles between typed and voice controls and clears errors', async () => {
    instantSpeech();
    const rec = installSpeechRecognition();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await user.click(await screen.findByRole('button', { name: /start answer/i }));
    act(() => rec.latest().fail('no-speech'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No speech was detected. Please try again or type your answer.');
    await user.click(screen.getByRole('button', { name: /type answer/i }));
    expect(chip()).toHaveTextContent('Waiting for your answer');
    await user.click(screen.getByRole('button', { name: /use microphone/i }));
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start answer/i })).toBeInTheDocument();
  });

  it('[TC-FE-VOICE-007] a Hindi interview recognises and speaks in hi-IN, with Hindi interviewer phrases', async () => {
    const tts = instantSpeech();
    const rec = installSpeechRecognition();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview({ topic: 'Java', interviewLanguage: 'hi-IN' }) } });
    await waitFor(() => expect(rec.latest().lang).toBe('hi-IN'));
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await screen.findByRole('button', { name: /start answer/i });
    expect(tts.spoken[0]).toMatchObject({ text: 'Java इंटरव्यू में आपका स्वागत है।', lang: 'hi-IN' });
    expect(tts.spoken.every((s) => s.lang === 'hi-IN')).toBe(true);
  });

  it('[TC-FE-VOICE-008] the speaking indicator is shown only while the interviewer is actually speaking', async () => {
    const tts = holdSpeech();
    installSpeechRecognition();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    expect(screen.getByText('Interviewer is speaking')).toBeInTheDocument();
    while (tts.pending.length) await act(async () => void tts.finishNext());
    expect(screen.queryByText('Interviewer is speaking')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start answer/i })).toBeInTheDocument();
  });
});

describe('InterviewScreen — avatar in the room', () => {
  it('[TC-FE-AVTR-001] the avatar image failing to load shows the Lucide microphone placeholder, never an emoji (UI-7)', async () => {
    instantSpeech();
    const telemetry = captureTelemetry();
    const { unmount } = renderInterviewRoom({ state: { interview: startedInterview() } });
    fireEvent.error(screen.getByAltText('Interviewer'));
    const placeholder = await screen.findByText('Interviewer avatar unavailable');
    const container = placeholder.parentElement as HTMLElement;
    expect(container.querySelector('svg.lucide-mic')).not.toBeNull();
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    unmount();
    await waitFor(() => expect(telemetry.events().some((e) => e.eventType === 'AVATAR_FALLBACK_USED' && e.data?.fallbackType === 'media_missing')).toBe(true));
  });

  it('[TC-FE-AVTR-002] the avatar label follows the turn: Ready before start, Speaking while asking, Thinking once the review takes over 3 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const tts = holdSpeech();
    let release: () => void = () => undefined;
    let received = false;
    server.use(
      http.post(`${API}/interview/answer`, async () => {
        received = true;
        await new Promise<void>((r) => (release = r));
        return ok(answerResponse());
      })
    );
    captureTelemetry();
    const { user } = renderInterviewRoom({ state: { interview: startedInterview() } });
    expect(avatarLabel()).toBe('Ready');
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    for (let i = 0; i < 4; i += 1) await act(async () => void tts.finishNext());
    expect(tts.pending[0]?.text).toBe('What is a React hook?');
    expect(avatarLabel()).toBe('Speaking');
    await act(async () => void tts.finishNext());
    expect(avatarLabel()).toBe('Listening');
    await user.type(answerBox(), 'An answer long enough');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await waitFor(() => expect(received).toBe(true));
    expect(avatarLabel()).toBe('Listening');
    await act(async () => void (await vi.advanceTimersByTimeAsync(3300)));
    expect(chip()).toHaveTextContent('Reviewing your answer');
    expect(avatarLabel()).toBe('Thinking');
    release();
    await screen.findByText('How does useEffect cleanup work?');
  });

  it('[TC-FE-AVTR-003] the room telemetry batch records avatar state changes and TTS lead-in playback, flushed on leaving', async () => {
    instantSpeech();
    answerBackend(() => ok(answerResponse({ presentation: plan() })));
    const telemetry = captureTelemetry();
    const { user, unmount } = await startFresh();
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await screen.findByText('How does useEffect cleanup work?');
    unmount();
    await waitFor(() => expect(telemetry.batches.length).toBeGreaterThan(0));
    const types = telemetry.events().map((e) => e.eventType);
    expect(types).toContain('AVATAR_STATE_CHANGED');
    expect(types).toContain('TTS_PLAYBACK_STARTED');
    expect(types).toContain('TTS_PLAYBACK_COMPLETED');
    expect(types).toContain('ANSWER_ROUND_TRIP_MEASURED');
    const rt = telemetry.events().find((e) => e.eventType === 'ANSWER_ROUND_TRIP_MEASURED');
    expect(rt?.data).toMatchObject({ attempt: 1, latencyTier: 'INSTANT' });
  });

  it('[TC-FE-AVTR-004] a telemetry endpoint failure never surfaces in the interview UI', async () => {
    instantSpeech();
    server.use(http.post(`${API}/interview/:id/client-telemetry`, () => fail(500, 'telemetry down')));
    answerBackend(() => ok(answerResponse({ interview: { isCompleted: true, status: 'completed' }, nextQuestion: undefined })));
    const { user } = await startFresh();
    await user.type(answerBox(), 'A hook is a function.');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await waitFor(() => expect(currentLocation()).toBe(`/report/${INTERVIEW_ID}`), { timeout: 3000 });
    expect(screen.queryByText('telemetry down')).not.toBeInTheDocument();
  });
});

describe('InterviewScreen — stale responses', () => {
  it('[TC-FE-IV-077] leaving the room while an answer is in flight: the late response neither navigates nor speaks', async () => {
    const tts = instantSpeech();
    let release: () => void = () => undefined;
    let received = false;
    server.use(
      http.post(`${API}/interview/answer`, async () => {
        received = true;
        await new Promise<void>((r) => (release = r));
        return ok(answerResponse({ interview: { isCompleted: true, status: 'completed' }, nextQuestion: undefined }));
      })
    );
    captureTelemetry();
    const { user, unmount } = await startFresh();
    await user.type(answerBox(), 'An answer long enough');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await waitFor(() => expect(received).toBe(true));
    const spokenBefore = tts.texts().length;
    unmount();
    release();
    await new Promise((r) => setTimeout(r, 1200));
    expect(tts.texts().length).toBe(spokenBefore);
    expect(within(document.body).queryByText('Interview complete')).not.toBeInTheDocument();
  });
});
