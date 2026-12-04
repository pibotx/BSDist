/**
 * task-actions.js -- Pure Action Planning & Quota Synchronization
 * 
 * Generates executable resolution plans for active daily tasks
 * (Cooking batch execution, Store Orders, and Auto-Fish goal sync).
 * Fully decoupled from browser APIs for 100% automated testability.
 */

import { suggestOptimalRecipe } from './task-core.js';

/**
 * Builds an actionable resolution plan for a given daily task.
 */
export function buildTaskActionPlan(task, carriedItems = [], currentEnergy = 100, currentGold = 1000) {
  if (!task || typeof task !== 'object') {
    return {
      taskId: 'unknown',
      actionType: 'NONE',
      canExecute: false,
      buttonLabel: 'Unavailable',
      disabledReason: 'Invalid task object',
      requiredItems: [],
      portionsNeeded: 0,
      estimatedEnergyCost: 0,
      estimatedGoldCost: 0
    };
  }

  const taskId = task.id || '';
  const goal = task.goal ?? (task.id === 'cook15' ? 15 : task.id === 'cook5' ? 5 : 1);
  const current = task.current ?? 0;
  const portionsNeeded = Math.max(0, goal - current);

  // If already done, no action needed
  if (task.done || portionsNeeded === 0) {
    return {
      taskId,
      actionType: taskId.startsWith('cook') ? 'COOK_BATCH' : taskId.startsWith('order') ? 'DELIVER_ORDER' : 'SYNC_FISHING',
      canExecute: false,
      buttonLabel: '✔ Completed',
      disabledReason: 'Task is already complete',
      requiredItems: [],
      portionsNeeded: 0,
      estimatedEnergyCost: 0,
      estimatedGoldCost: 0
    };
  }

  // 1. Cooking Tasks (cook5, cook15)
  if (taskId === 'cook5' || taskId === 'cook15') {
    const suggestion = suggestOptimalRecipe(carriedItems);
    const portionsAvailable = suggestion.portionsPossible || 0;
    const recipeName = suggestion.recipeName || 'Grilled Fish';

    if (portionsAvailable === 0) {
      return {
        taskId,
        actionType: 'COOK_BATCH',
        canExecute: false,
        buttonLabel: 'Missing Ingredients',
        disabledReason: 'No raw fish or eggs in inventory (Auto-Fish to stock)',
        requiredItems: [{ id: 'raw_fish', count: portionsNeeded, name: 'Raw Fish' }],
        portionsNeeded,
        estimatedEnergyCost: portionsNeeded * 2,
        estimatedGoldCost: 0
      };
    }

    const batchSize = Math.min(portionsNeeded, portionsAvailable);
    const energyRequired = batchSize * 2;

    if (currentEnergy < 2) {
      return {
        taskId,
        actionType: 'COOK_BATCH',
        canExecute: false,
        buttonLabel: 'Low Energy (Rest First)',
        disabledReason: `Need at least 2 energy to cook (Current: ${currentEnergy})`,
        requiredItems: [{ id: 'raw_fish', count: batchSize, name: recipeName }],
        portionsNeeded: batchSize,
        estimatedEnergyCost: energyRequired,
        estimatedGoldCost: 0
      };
    }

    return {
      taskId,
      actionType: 'COOK_BATCH',
      canExecute: true,
      buttonLabel: `🍳 Quick Cook (${batchSize}x ${recipeName})`,
      disabledReason: null,
      requiredItems: [{ id: 'raw_fish', count: batchSize, name: recipeName }],
      portionsNeeded: batchSize,
      estimatedEnergyCost: energyRequired,
      estimatedGoldCost: 0
    };
  }

  // 2. Store Order Tasks (order2, order5)
  if (taskId === 'order2' || taskId === 'order5') {
    return {
      taskId,
      actionType: 'DELIVER_ORDER',
      canExecute: true,
      buttonLabel: `📦 Fulfill Orders (${portionsNeeded}x left)`,
      disabledReason: null,
      requiredItems: [],
      portionsNeeded,
      estimatedEnergyCost: 0,
      estimatedGoldCost: 0
    };
  }

  // 3. Fishing Tasks (fish5, fish12, fish25)
  if (taskId === 'fish5' || taskId === 'fish12' || taskId === 'fish25') {
    return {
      taskId,
      actionType: 'SYNC_FISHING',
      canExecute: true,
      buttonLabel: `🎣 Auto-Fish Goal (${current}/${goal})`,
      disabledReason: null,
      requiredItems: [{ id: 'tool:rod', count: 1, name: 'Fishing Rod' }],
      portionsNeeded,
      estimatedEnergyCost: portionsNeeded * 3,
      estimatedGoldCost: 0
    };
  }

  // Default fallback for other tasks
  return {
    taskId,
    actionType: 'NONE',
    canExecute: false,
    buttonLabel: `${current}/${goal}`,
    disabledReason: 'Manual task execution required',
    requiredItems: [],
    portionsNeeded,
    estimatedEnergyCost: 0,
    estimatedGoldCost: 0
  };
}

/**
 * Checks active daily tasks and evaluates whether Auto-Fish should halt.
 */
export function evaluateFishingQuota(activeTasks = [], successfulCatches = 0) {
  if (!Array.isArray(activeTasks) || activeTasks.length === 0) {
    return { shouldHalt: false, linkedTask: null, quotaTarget: 0 };
  }

  const fishingTask = activeTasks.find((t) => t && (t.id === 'fish5' || t.id === 'fish12' || t.id === 'fish25'));
  if (!fishingTask) {
    return { shouldHalt: false, linkedTask: null, quotaTarget: 0 };
  }

  const goal = fishingTask.goal ?? (fishingTask.id === 'fish25' ? 25 : fishingTask.id === 'fish12' ? 12 : 5);
  const current = Math.max(fishingTask.current ?? 0, successfulCatches);
  const isDone = !!fishingTask.done || current >= goal;

  return {
    shouldHalt: isDone,
    linkedTask: fishingTask.id,
    quotaTarget: goal
  };
}
