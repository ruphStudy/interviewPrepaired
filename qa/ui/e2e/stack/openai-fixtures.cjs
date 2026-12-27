/**
 * QA Phase 5 full-stack E2E: deterministic answers for the local OpenAI mock (provider boundary only).
 *
 * Without fixtures the mock answers every JSON prompt with {"mock":true}, which is not a usable interview
 * question, evaluation or report. These fixtures answer each practice-interview prompt family with fixed,
 * schema-valid JSON, using the same prompt markers and shapes as the backend API suite
 * (backend/test/api/interview/fixtures.ts), so journeys can assert exact scores and text in the browser and
 * in the database. Nothing here touches the application: the backend still builds its own prompts, parses
 * the provider output with its own code and saves its own documents.
 *
 * Question selection is stateless: the first bank question not already present in the prompt (the backend
 * lists "Previously asked" questions), so concurrent tests never influence each other.
 */
'use strict';

const E2E_AI = {
  /** Per-answer evaluation score (both dimensions and overall). */
  score: 7,
  /** Deliberately not the average of the answers: the service must ignore the model's arithmetic. */
  modelOverallScore: 9.9,
  summary: 'QA E2E deterministic summary: the candidate explained trade-offs clearly and gave production examples.',
  strengths: ['Explains trade-offs with concrete production examples', 'Structures answers clearly'],
  weaknesses: ['Could quantify impact more often'],
  recommendation: 'Practise quantifying the impact of each design decision.',
  competencies: ['QA Async Programming', 'QA API Design', 'QA Data Modelling', 'QA Debugging Practice'],
  questionBank: [
    'How does the Node.js event loop schedule timers versus I/O callbacks?',
    'Describe how you would design idempotent REST endpoints for payments.',
    'Which indexing strategy would you choose for a heavily filtered MongoDB collection, and why?',
    'Walk me through debugging a memory leak in a long-running service.',
    'Explain backpressure when piping readable streams into slow writers.',
    'How would you version a public HTTP API without breaking older clients?',
    'Compare embedding versus referencing documents for an order history model.',
    'What steps would you take to reproduce an intermittent race condition?',
    'How do worker threads differ from the cluster module for CPU-bound jobs?',
    'Explain how you would paginate a large result set consistently under concurrent writes.',
  ],
};

const promptOf = (body) =>
  (Array.isArray(body && body.messages) ? body.messages : [])
    .map((m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => p.text || '').join(' ') : ''))
    .join('\n');

/**
 * Hiring pipeline (QA-5 E2E workstream E4): JD analysis -> skills -> competencies, resume parsing, screening,
 * interview blueprint, question materialization, answer evaluation, follow-up plan and the employer report.
 * Same prompt markers and shapes as backend/test/api/employer/{jobDescriptions,resumes}.api.test.ts and
 * backend/test/api/assessments/fixtures.ts. Every marker is unique to its service (checked with grep), and
 * these are registered BEFORE the practice fixtures because the blueprint prompt also contains
 * "You are an expert interview designer" (first matching fixture wins).
 */
const E2E_HIRING = {
  competencies: ['API Design', 'Data Modelling', 'Team Communication'],
  questionTexts: [
    'How would you version a public REST API without breaking existing clients?',
    'How would you model a one-to-many relationship in MongoDB, and when would you embed instead of reference?',
    'Tell me about a time you resolved a disagreement during a design review.',
  ],
  /** Per-question evaluation scores (1-5); question 2 is weak so the evidence matrix flags a follow-up. */
  evaluationScores: [5, 2, 4],
  screeningScore: 78,
  executiveSummary: 'QA E2E executive summary: strong API design evidence, weaker data-modelling evidence.',
  blueprintTitle: 'QA Backend Interview Plan',
};

function installHiringFixtures(mock) {
  const H = E2E_HIRING;
  mock.addFixture({
    match: /job description analyst/,
    content: {
      jobTitle: 'Senior Backend Engineer',
      summary: 'Builds and operates TypeScript REST APIs on MongoDB.',
      rolePurpose: 'Own the payments API platform.',
      responsibilities: ['Design REST APIs', 'Model data in MongoDB', 'Lead design reviews'],
      requirements: { mandatory: ['4+ years Node.js and TypeScript', 'MongoDB'], preferred: ['Kubernetes'] },
      experience: { minYears: 4, maxYears: null, description: '4+ years' },
      education: [],
      domainKnowledge: [],
      technicalKeywords: ['TypeScript', 'MongoDB', 'REST'],
      toolsTechnologies: ['Kubernetes'],
      softSkillKeywords: ['communication'],
      location: null,
      workplaceType: null,
      employmentType: null,
      compensation: null,
      confidence: { overall: 0.9, ambiguousSections: [] },
    },
  });
  mock.addFixture({
    match: /extracting a normalized, de-duplicated list of skills/,
    content: {
      skills: [
        { name: 'TypeScript', category: 'technical', requirement: 'mandatory', proficiency: 'advanced', importance: 'critical', evidence: ['TypeScript'], aliases: [], confidence: 0.9 },
        { name: 'MongoDB', category: 'tool', requirement: 'mandatory', proficiency: 'intermediate', importance: 'high', evidence: ['MongoDB'], aliases: [], confidence: 0.85 },
        { name: 'REST', category: 'technical', requirement: 'mandatory', proficiency: 'advanced', importance: 'high', evidence: ['REST APIs'], aliases: [], confidence: 0.85 },
      ],
    },
  });
  mock.addFixture({
    match: /defining the competency model/,
    content: {
      competencies: [
        { name: H.competencies[0], description: 'Designs evolvable APIs.', category: 'technical', importance: 'critical', weight: 40, skillNames: ['TypeScript', 'REST'], evidence: ['Design REST APIs'], interviewSignals: ['Explains versioning'], confidence: 0.9 },
        { name: H.competencies[1], description: 'Models document data.', category: 'technical', importance: 'critical', weight: 35, skillNames: ['MongoDB'], evidence: ['Model data'], interviewSignals: ['Embedding vs referencing'], confidence: 0.9 },
        { name: H.competencies[2], description: 'Communicates designs.', category: 'communication', importance: 'medium', weight: 25, skillNames: [], evidence: ['Lead design reviews'], interviewSignals: ['Resolves disagreements'], confidence: 0.8 },
      ],
    },
  });
  mock.addFixture({
    match: /expert resume\/CV parser/,
    content: {
      name: { fullName: 'Aarav Mehta', firstName: 'Aarav', lastName: 'Mehta' },
      contact: { email: null, phone: '+91 98200 11223', location: 'Pune', linkedinUrl: null, githubUrl: null, portfolioUrl: null },
      headline: 'Backend engineer, payments platform',
      summary: 'Five years building TypeScript services on MongoDB.',
      totalExperienceYears: 5,
      experience: [{ company: 'Globex Payments', title: 'Senior Software Engineer', location: 'Pune', startDate: '2020', endDate: null, isCurrent: true, durationMonths: 60, responsibilities: ['Public REST APIs'], achievements: ['Cut p99 latency by 40%'], technologies: ['TypeScript', 'MongoDB'] }],
      education: [{ institution: 'QA Institute of Technology', degree: 'BTech', field: 'Computer Science', startYear: 2014, endYear: 2018 }],
      skills: ['TypeScript', 'REST', 'MongoDB'],
      toolsTechnologies: ['Docker'],
      certifications: [],
      projects: [],
      languages: ['English', 'Hindi'],
      confidence: { overall: 0.9, ambiguousSections: [] },
    },
  });
  mock.addFixture({
    match: /expert technical recruiter comparing ONE candidate/,
    content: {
      overallScore: H.screeningScore,
      recommendation: 'match',
      skillMatch: { score: 80, matchedSkills: ['TypeScript', 'REST'], missingSkills: [], partialSkills: ['MongoDB'] },
      competencyMatch: [
        { competencyName: H.competencies[0], score: 82, evidence: ['Designed public REST APIs'] },
        { competencyName: H.competencies[1], score: 70, evidence: ['Owned document schemas'] },
        { competencyName: H.competencies[2], score: 75, evidence: ['Led design reviews'] },
      ],
      experienceMatch: { score: 80, summary: 'Five years of backend work' },
      educationMatch: { score: 70, summary: 'Relevant degree' },
      strengths: ['API design'],
      concerns: ['Limited schema migration evidence'],
      confidence: 0.8,
    },
  });
  mock.addFixture({
    match: /STRUCTURED INTERVIEW PLAN/,
    content: {
      title: H.blueprintTitle,
      estimatedDurationMinutes: 45,
      sections: [
        {
          title: 'API and data design',
          objective: 'Probe API and data modelling depth',
          durationMinutes: 30,
          category: 'technical',
          competencies: [H.competencies[0], H.competencies[1]],
          skills: ['TypeScript', 'MongoDB', 'REST'],
          questionPlan: [
            { intent: 'Explore how the candidate versions a public REST API', difficulty: 'medium', evidenceExpected: ['versioning'], followUpFocus: ['breaking changes'] },
            { intent: 'Explore how the candidate models one-to-many data in a document store', difficulty: 'hard', evidenceExpected: ['embedding vs referencing'], followUpFocus: ['indexes'] },
          ],
        },
        {
          title: 'Collaboration',
          objective: 'Probe communication in design reviews',
          durationMinutes: 15,
          category: 'behavioral',
          competencies: [H.competencies[2]],
          skills: [],
          questionPlan: [{ intent: 'Explore a disagreement resolved in a design review', difficulty: 'easy', evidenceExpected: ['concrete example'], followUpFocus: ['outcome'] }],
        },
      ],
      focusAreas: ['Data modelling depth'],
      avoidAreas: [],
    },
  });
  mock.addFixture({
    match: /FINAL, CANDIDATE-FACING questions/,
    content: {
      questions: H.questionTexts.map((questionText, index) => ({
        index,
        questionText,
        difficulty: ['medium', 'hard', 'easy'][index],
        competencyNames: [H.competencies[index]],
        skillNames: index === 0 ? ['REST'] : index === 1 ? ['MongoDB'] : [],
        evaluationIntent: 'Reveal applied reasoning',
        evidenceExpected: ['specific example'],
        followUpFocus: ['trade-offs'],
      })),
    },
  });
  mock.addFixture({
    match: /interview evaluator scoring a CANDIDATE'S ANSWERS/,
    content: {
      evaluations: H.evaluationScores.map((overallScore, index) => ({
        index,
        overallScore,
        competencyScores: [{ competencyName: H.competencies[index], score: overallScore, evidence: ['Grounded in the answer'], missingEvidence: overallScore < 3 ? ['No indexing strategy described'] : [] }],
        strengths: ['Clear structure'],
        concerns: overallScore < 3 ? ['Shallow on trade-offs'] : [],
        evidenceSummary: `Evidence summary for question ${index + 1}`,
      })),
    },
  });
  mock.addFixture({
    match: /drafting FOLLOW-UP interview questions/,
    content: {
      competencies: H.competencies.map((competencyName) => ({
        competencyName,
        questions: [{ question: `Follow-up probe for ${competencyName}: walk me through a concrete trade-off you made.`, objective: 'Validate missing evidence', evidenceToValidate: ['trade-off'], difficulty: 'medium' }],
      })),
    },
  });
  mock.addFixture({
    match: /EMPLOYER-FACING interview report writer/,
    content: {
      executiveSummary: H.executiveSummary,
      competencySummaries: H.competencies.map((competencyName) => ({ competencyName, summary: `Summary for ${competencyName}` })),
      demonstratedStrengths: ['API versioning'],
      evidenceGaps: ['Indexing strategy'],
      followUpPriorities: [H.competencies[1]],
      interviewerNotes: ['Probe schema migrations'],
    },
  });
}

function installE2EFixtures(mock) {
  installHiringFixtures(mock);
  const { score } = E2E_AI;
  mock.addFixture({
    match: /You are an expert interview designer/,
    content: JSON.stringify({
      competencies: E2E_AI.competencies.map((name) => ({ name, description: `Ability to demonstrate ${name} in realistic engineering work.`, weight: 25 })),
      evaluationRules: 'Score evidence of depth, accuracy and clarity.',
      questionStrategy: 'Cover each competency once before probing deeper.',
      reportStrategy: 'Summarise per competency with concrete next steps.',
    }),
  });
  mock.addFixture({
    match: /You are a PROFESSIONAL INTERVIEWER/,
    content: (body) => {
      const prompt = promptOf(body);
      const question = E2E_AI.questionBank.find((q) => !prompt.includes(q)) || E2E_AI.questionBank[0];
      return JSON.stringify({ question, questionType: 'technical-concept', expectedPoints: ['Point A', 'Point B'], followUpTopics: [], suggestedTimeLimit: 120 });
    },
  });
  mock.addFixture({
    match: /You are an EXPERT EVALUATOR/,
    content: JSON.stringify({
      dimensions: [
        { name: 'technical', label: 'Technical Knowledge', score, description: 'Depth', evidence: ['Named the relevant mechanism'], missingEvidence: [] },
        { name: 'communication', label: 'Communication', score, description: 'Clarity', evidence: ['Structured answer'], missingEvidence: [] },
      ],
      overallScore: score,
      strengths: E2E_AI.strengths,
      weaknesses: E2E_AI.weaknesses,
      suggestions: [E2E_AI.recommendation],
      missingPoints: [],
    }),
  });
  mock.addFixture({
    match: /You are an EXPERT CAREER COACH/,
    content: JSON.stringify({
      overallScore: E2E_AI.modelOverallScore,
      interviewReadinessScore: 6,
      summary: E2E_AI.summary,
      recommendations: [E2E_AI.recommendation],
      strengthsOverview: E2E_AI.strengths,
      weaknessesOverview: E2E_AI.weaknesses,
      suggestedLearningPath: [],
      recommendedNextTopics: [],
      nextSteps: ['Run one more practice interview on API design'],
    }),
  });
  mock.addFixture({ match: /You are generating the ideal answer/, content: JSON.stringify({ answer: 'QA model answer: a complete paragraph explaining the expected approach.' }) });
  mock.addFixture({
    match: /Extract key facts from this answer/,
    content: JSON.stringify({ claims: [], achievements: [], experienceDetails: [], numbers: [], projects: [], leadershipExamples: [], certifications: [], contradictions: [] }),
  });
  mock.addFixture({
    match: /track competency coverage/,
    content: JSON.stringify({ assessedCompetencies: [{ name: E2E_AI.competencies[0], evidenceFound: ['Explained the mechanism'], coverageIncrease: 50 }] }),
  });
}

module.exports = { installE2EFixtures, E2E_AI, E2E_HIRING };
