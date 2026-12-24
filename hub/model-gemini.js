// Contract 5.9, THE ADAPTERS OVER HTTP, gemini. No word of an error that a provider sends leaves this file.
import {adapter, count, effortOf} from './model-anthropic.js'
import {prompt, maxOutput} from './model-wire.js'

function request({route, parts, schema}, tools) {
  const {system} = prompt(parts),
    effort = effortOf(route)
  const model = encodeURIComponent(route.model.replace(/^models\//, ''))
  return {
    url: 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':streamGenerateContent?alt=sse',
    headers: key => ({'x-goog-api-key': key}),
    body: {
      ...(system ? {systemInstruction: {parts: [{text: system}]}} : {}),
      contents: [
        {
          role: 'user',
          // A picked file, a picture, sound, a video or a PDF, stands behind the part that names it.
          parts: parts
            .filter(part => part.trusted !== true)
            .flatMap(({text, file, data}) => [{text}, ...(data ? [{inlineData: {mimeType: file.type, data}}] : [])])
        }
      ],
      generationConfig: {
        maxOutputTokens: maxOutput,
        ...(effort ? {thinkingConfig: {thinkingLevel: effort}} : {}),
        ...(schema ? {responseMimeType: 'application/json', responseJsonSchema: schema} : {})
      },
      ...(tools.length
        ? {
            tools: [
              {
                functionDeclarations: tools.map(({name, description, schema}) => ({
                  name,
                  description,
                  parametersJsonSchema: schema
                }))
              }
            ]
          }
        : {})
    }
  }
}

function read() {
  const calls = new Map()
  let stop = null
  // Before the stop, what the model writes can still grow. Reasoning is counted beside the candidates.
  const usageOf = u => {
    const written = count(u.candidatesTokenCount),
      reasoning = count(u.thoughtsTokenCount)
    return {
      input: count(u.promptTokenCount),
      cacheRead: count(u.cachedContentTokenCount),
      cacheWrite: 'unknown',
      output: !stop || written === 'unknown' ? 'unknown' : count(written + (reasoning === 'unknown' ? 0 : reasoning)),
      reasoning: stop ? reasoning : 'unknown'
    }
  }
  return {
    calls,
    end: () => stop,
    take(value) {
      if (value.error) throw new Error('invalid_answer')
      const candidate = value.candidates?.[0]
      let delta = ''
      for (const part of candidate?.content?.parts ?? []) {
        if (part.thought === true) continue
        if (part.functionCall)
          calls.set(calls.size, {name: part.functionCall.name, args: JSON.stringify(part.functionCall.args ?? {})})
        else delta += part.text ?? ''
      }
      // A request that is blocked has no candidate and no finish reason, and it is no empty answer.
      const reason = value.promptFeedback?.blockReason ? 'BLOCKED' : candidate?.finishReason
      if (reason) stop = reason === 'STOP' ? 'reply' : reason === 'MAX_TOKENS' ? 'length' : 'other'
      return {delta, usage: value.usageMetadata && usageOf(value.usageMetadata), done: !!reason}
    }
  }
}

export const createGemini = options => adapter({request, read}, options)
