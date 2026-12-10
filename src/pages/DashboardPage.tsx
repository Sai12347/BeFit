import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/lib/auth-context';
import { apiRequest } from '@/lib/api';
import { MacroRing, ProgressBar, LoadingSpinner, EmptyState } from '@/components/ui';
import { todayString, formatDisplayDate, mealTypeLabel, generateDietPlan } from '@/lib/utils';
import { goalLabel } from '@/types';
import { Meal, MealItem, WeightLog } from '@/types';
import { Plus, TrendingUp, UtensilsCrossed, Scale, Flame, Target, Apple, ChevronRight, Droplets, Sparkles, Check, ChefHat, X, ExternalLink, Clock } from 'lucide-react';

interface BudgetSuggestion {
  spoonacular_id: number;
  name: string;
  image: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  serving_size: string;
  dietary_tags: string[];
  readyInMinutes?: number | null;
  ingredients?: string[];
  steps?: string[];
  sourceUrl?: string;
}

interface MealWithItems extends Meal {
  meal_items: (MealItem & { food: { name: string; calories: number; protein: number; carbs: number; fat: number } })[];
}

export function DashboardPage() {
  const { profile } = useAuth();
  const [meals, setMeals] = useState<MealWithItems[]>([]);
  const [recentWeights, setRecentWeights] = useState<WeightLog[]>([]);
  const [waterMl, setWaterMl] = useState(0);
  const [loading, setLoading] = useState(true);
  const [budgetMeals, setBudgetMeals] = useState<BudgetSuggestion[]>([]);
  const [loadingBudget, setLoadingBudget] = useState(false);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [loggedIds, setLoggedIds] = useState<Record<number, boolean>>({});
  const [selectedMealType, setSelectedMealType] = useState<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner');
  const [selectedRecipe, setSelectedRecipe] = useState<BudgetSuggestion | null>(null);
  const [loadingPlanRecipe, setLoadingPlanRecipe] = useState<string | null>(null);

  async function openPlanMealRecipe(meal: {
    name: string;
    mealType: string;
    targetCalories: number;
    suggestedFoods: string[];
  }) {
    setLoadingPlanRecipe(meal.mealType);
    const query = meal.suggestedFoods.slice(0, 2).join(' ');
    const dietParam =
      profile?.dietary_preference && profile.dietary_preference !== 'none'
        ? `&diet=${encodeURIComponent(profile.dietary_preference)}`
        : '';

    const { data } = await apiRequest<{ configured: boolean; data: BudgetSuggestion[] }>(
      `/api/spoonacular/foods?query=${encodeURIComponent(query)}&maxCalories=${Math.max(250, meal.targetCalories + 150)}&number=1${dietParam}`
    );

    setLoadingPlanRecipe(null);

    const found = data?.data?.[0];
    if (found) {
      setSelectedRecipe(found);
      return;
    }

    // Fallback built-in recipe using the exact suggested foods so a recipe always opens
    const foods = meal.suggestedFoods;
    const estProtein = Math.round((meal.targetCalories * 0.3) / 4);
    const estCarbs = Math.round((meal.targetCalories * 0.4) / 4);
    const estFat = Math.round((meal.targetCalories * 0.3) / 9);

    setSelectedRecipe({
      spoonacular_id: Date.now(),
      name: `${meal.name}: ${foods.slice(0, 3).join(' & ')} Bowl`,
      image: '',
      calories: meal.targetCalories,
      protein: estProtein,
      carbs: estCarbs,
      fat: estFat,
      serving_size: '1 balanced serving',
      dietary_tags: profile?.dietary_preference && profile.dietary_preference !== 'none' ? [profile.dietary_preference] : [],
      readyInMinutes: 15,
      ingredients: [
        ...foods.map((f) => `1 serving ${f}`),
        '1 tsp olive oil or ghee',
        'Salt, pepper, and herbs/spices to taste',
      ],
      steps: [
        `Wash and prep your ${foods.join(', ')}.`,
        `Cook the primary protein/grain (${foods[0]}${foods[1] ? ` and ${foods[1]}` : ''}) over medium heat with 1 tsp oil and seasonings until tender and cooked through.`,
        `Combine all ingredients in a bowl, adjust seasoning, and serve fresh to stay around ${meal.targetCalories} kcal.`,
      ],
    });
  }

  async function loadData() {
    const today = todayString();

    const [mealsRes, weightsRes, waterRes] = await Promise.all([
      apiRequest<{ data: MealWithItems[] }>(`/api/meals?date=${encodeURIComponent(today)}`),
      apiRequest<{ data: WeightLog[] }>('/api/weight-logs?order=desc&limit=7'),
      apiRequest<{ data: { amount_ml: number } }>(`/api/water?date=${encodeURIComponent(today)}`),
    ]);

    setMeals(mealsRes.data?.data ?? []);
    setRecentWeights(weightsRes.data?.data ?? []);
    setWaterMl(waterRes.data?.data?.amount_ml ?? 0);
    setLoading(false);
  }

  useEffect(() => {
    loadData();
  }, [profile?.updated_at, profile?.weight_kg]);

  async function adjustWater(delta: number) {
    const today = todayString();
    const { data } = await apiRequest<{ data: { amount_ml: number } }>('/api/water', {
      method: 'POST',
      body: JSON.stringify({ date: today, delta_ml: delta }),
    });
    if (data?.data) {
      setWaterMl(data.data.amount_ml);
    }
  }

  async function fetchBudgetSuggestions(remainingCal: number) {
    setLoadingBudget(true);
    setBudgetError(null);
    const maxCal = Math.max(150, Math.round(remainingCal));
    const dietParam =
      profile?.dietary_preference && profile.dietary_preference !== 'none'
        ? `&diet=${encodeURIComponent(profile.dietary_preference)}`
        : '';
    const { data, error } = await apiRequest<{ configured: boolean; data: BudgetSuggestion[]; message?: string }>(
      `/api/spoonacular/foods?maxCalories=${maxCal}&number=4${dietParam}`
    );
    setLoadingBudget(false);
    if (error) {
      setBudgetError(error);
    } else if (data && !data.configured) {
      setBudgetError(data.message || 'Spoonacular API key not configured.');
    } else {
      setBudgetMeals(data?.data ?? []);
    }
  }

  async function quickLogBudgetMeal(item: BudgetSuggestion) {
    const { error } = await apiRequest('/api/meals/quick-log', {
      method: 'POST',
      body: JSON.stringify({
        date: todayString(),
        meal_type: selectedMealType,
        food: {
          name: item.name,
          calories: item.calories,
          protein: item.protein,
          carbs: item.carbs,
          fat: item.fat,
          serving_size: item.serving_size,
          dietary_tags: item.dietary_tags,
        },
        quantity: 1,
      }),
    });
    if (!error) {
      setLoggedIds((prev) => ({ ...prev, [item.spoonacular_id]: true }));
      await loadData();
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  const totals = meals.reduce(
    (acc, meal) => {
      meal.meal_items?.forEach((item) => {
        const q = Number(item.quantity) || 1;
        acc.calories += item.food.calories * q;
        acc.protein += item.food.protein * q;
        acc.carbs += item.food.carbs * q;
        acc.fat += item.food.fat * q;
      });
      return acc;
    },
    { calories: 0, protein: 0, carbs: 0, fat: 0 }
  );

  const calorieGoal = profile?.daily_calorie_goal ?? 2000;
  const proteinGoal = profile?.protein_goal ?? 150;
  const carbsGoal = profile?.carbs_goal ?? 200;
  const fatGoal = profile?.fat_goal ?? 65;

  const latestWeight = recentWeights[0]?.weight_kg ?? profile?.weight_kg ?? 0;
  const startWeight = recentWeights.length > 0 ? recentWeights[recentWeights.length - 1].weight_kg : latestWeight;
  const weightChange = latestWeight - startWeight;

  const greetingName = profile?.name?.split(' ')[0] ?? 'there';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div>
        <h1 className="text-2xl md:text-3xl font-display font-bold text-neutral-800">
          {greeting}, {greetingName}
        </h1>
        <p className="text-neutral-500 mt-1">{formatDisplayDate(todayString())}</p>
      </div>

      {/* Calorie overview card */}
      <div className="card p-6">
        <div className="flex flex-col md:flex-row items-center gap-6">
          <MacroRing
            consumed={totals.calories}
            goal={calorieGoal}
            label="Calories"
            unit=""
            size={140}
            color="#22c55e"
          />
          <div className="flex-1 w-full space-y-4">
            <div className="flex items-center gap-2">
              <Flame className="w-5 h-5 text-accent-500" />
              <h2 className="font-display font-semibold text-neutral-800">Today's Nutrition</h2>
            </div>
            <div className="space-y-3">
              <ProgressBar value={totals.protein} max={proteinGoal} label="Protein (g)" color="bg-blue-500" />
              <ProgressBar value={totals.carbs} max={carbsGoal} label="Carbs (g)" color="bg-amber-500" />
              <ProgressBar value={totals.fat} max={fatGoal} label="Fat (g)" color="bg-rose-400" />
            </div>
          </div>
        </div>
      </div>

      {/* Quick stats row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="card p-4">
          <div className="flex items-center gap-2 mb-1">
            <Target className="w-4 h-4 text-primary-600" />
            <span className="text-xs font-medium text-neutral-500">Goal</span>
          </div>
          <p className="text-sm font-semibold text-neutral-800 capitalize">
            {goalLabel(profile?.goal ?? 'maintain')}
          </p>
          {profile?.target_weight_change_kg && profile.goal !== 'maintain' ? (
            <p className="text-[11px] text-primary-600 font-medium mt-0.5">
              {profile.goal === 'lose' || profile.goal === 'fat_burn' ? 'Lose' : 'Gain'} {profile.target_weight_change_kg} kg
              {profile.target_weight_kg ? ` → ${profile.target_weight_kg} kg` : ''}
            </p>
          ) : null}
        </div>
        <div className="card p-4">
          <div className="flex items-center gap-2 mb-1">
            <Scale className="w-4 h-4 text-primary-600" />
            <span className="text-xs font-medium text-neutral-500">Current Weight</span>
          </div>
          <p className="text-sm font-semibold text-neutral-800">{latestWeight} kg</p>
        </div>
        <div className="card p-4">
          <div className="flex items-center gap-2 mb-1">
            <TrendingUp className="w-4 h-4 text-primary-600" />
            <span className="text-xs font-medium text-neutral-500">Change</span>
          </div>
          <p className={`text-sm font-semibold ${weightChange < 0 ? 'text-primary-600' : weightChange > 0 ? 'text-amber-600' : 'text-neutral-700'}`}>
            {weightChange === 0 ? 'No change' : `${weightChange > 0 ? '+' : ''}${weightChange.toFixed(1)} kg`}
          </p>
        </div>
        <div className="card p-4">
          <div className="flex items-center gap-2 mb-1">
            <UtensilsCrossed className="w-4 h-4 text-primary-600" />
            <span className="text-xs font-medium text-neutral-500">Meals Today</span>
          </div>
          <p className="text-sm font-semibold text-neutral-800">{meals.length}</p>
        </div>
      </div>

      {/* Water Intake Tracker */}
      <div className="card p-5">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 flex items-center justify-center">
              <Droplets className="w-5 h-5 text-blue-500" />
            </div>
            <div>
              <h2 className="font-display font-semibold text-neutral-800">Water Intake</h2>
              <p className="text-xs text-neutral-400">{waterMl} / 2500 ml today</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => adjustWater(-250)}
              disabled={waterMl <= 0}
              className="px-3 py-1.5 rounded-xl bg-neutral-100 hover:bg-neutral-200 text-neutral-600 text-xs font-medium disabled:opacity-40 transition-colors"
            >
              -250 ml
            </button>
            <button
              onClick={() => adjustWater(250)}
              className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-600 text-xs font-semibold transition-colors"
            >
              +250 ml
            </button>
            <button
              onClick={() => adjustWater(500)}
              className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
            >
              +500 ml
            </button>
          </div>
        </div>
        <div className="h-2.5 rounded-full bg-neutral-100 overflow-hidden">
          <div
            className="h-full rounded-full bg-blue-500 transition-all duration-300"
            style={{ width: `${Math.min(100, Math.round((waterMl / 2500) * 100))}%` }}
          />
        </div>
      </div>

      {/* Dynamic Daily Diet Adjustment */}
      <div className="card p-6">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-primary-50 flex items-center justify-center">
              <Sparkles className="w-5 h-5 text-primary-600" />
            </div>
            <div>
              <h2 className="font-display font-semibold text-neutral-800">Smart Diet Adjustment</h2>
              <p className="text-xs text-neutral-500">
                {Math.max(0, Math.round(calorieGoal - totals.calories))} kcal &amp;{' '}
                {Math.max(0, Math.round(proteinGoal - totals.protein))}g protein remaining today
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={selectedMealType}
              onChange={(e) => setSelectedMealType(e.target.value as 'breakfast' | 'lunch' | 'dinner' | 'snack')}
              className="text-xs px-2.5 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-neutral-700"
            >
              <option value="breakfast">Log to Breakfast</option>
              <option value="lunch">Log to Lunch</option>
              <option value="dinner">Log to Dinner</option>
              <option value="snack">Log to Snack</option>
            </select>
            <button
              onClick={() => fetchBudgetSuggestions(Math.max(200, calorieGoal - totals.calories))}
              disabled={loadingBudget}
              className="btn-primary text-xs py-2 px-3.5 whitespace-nowrap"
            >
              {loadingBudget ? 'Finding...' : 'Suggest Meals'}
            </button>
          </div>
        </div>

        {budgetError && (
          <p className="text-xs text-red-600 bg-red-50 rounded-xl px-3 py-2 mb-3">{budgetError}</p>
        )}

        {budgetMeals.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {budgetMeals.map((item) => {
              const isLogged = Boolean(loggedIds[item.spoonacular_id]);
              return (
                <div key={item.spoonacular_id} className="flex items-center gap-3 p-3 rounded-xl bg-neutral-50 border border-neutral-100">
                  {item.image && (
                    <img src={item.image} alt={item.name} className="w-14 h-14 rounded-xl object-cover flex-shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-neutral-800 truncate">{item.name}</div>
                    <div className="text-xs text-neutral-500 mt-0.5">
                      {item.calories} kcal · {item.protein}g P · {item.carbs}g C
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => setSelectedRecipe(item)}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white border border-neutral-200 text-neutral-700 hover:bg-neutral-100 flex items-center gap-1 transition-colors"
                      title="View full recipe"
                    >
                      <ChefHat className="w-3.5 h-3.5 text-primary-600" /> Recipe
                    </button>
                    <button
                      onClick={() => quickLogBudgetMeal(item)}
                      disabled={isLogged}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        isLogged
                          ? 'bg-primary-100 text-primary-700'
                          : 'bg-primary-600 text-white hover:bg-primary-700'
                      }`}
                    >
                      {isLogged ? <Check className="w-4 h-4" /> : '+ Log'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-neutral-400">
            Click <strong>Suggest Meals</strong> to get live Spoonacular recipes that fit your exact remaining calorie budget for today.
          </p>
        )}
      </div>

      {/* Quick actions */}
      <div className="grid grid-cols-2 gap-4">
        <Link to="/meals" className="card p-5 hover:shadow-md transition-shadow group">
          <div className="w-10 h-10 rounded-xl bg-primary-50 flex items-center justify-center mb-3">
            <Plus className="w-5 h-5 text-primary-600 group-hover:scale-110 transition-transform" />
          </div>
          <h3 className="font-display font-semibold text-neutral-800">Log a Meal</h3>
          <p className="text-sm text-neutral-500 mt-0.5">Add foods to today's plan</p>
        </Link>
        <Link to="/progress" className="card p-5 hover:shadow-md transition-shadow group">
          <div className="w-10 h-10 rounded-xl bg-accent-50 flex items-center justify-center mb-3">
            <Scale className="w-5 h-5 text-accent-600 group-hover:scale-110 transition-transform" />
          </div>
          <h3 className="font-display font-semibold text-neutral-800">Log Weight</h3>
          <p className="text-sm text-neutral-500 mt-0.5">Track your progress</p>
        </Link>
      </div>

      {/* Diet plan overview */}
      {profile && (
        <div className="card p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Apple className="w-5 h-5 text-primary-600" />
              <h2 className="font-display font-semibold text-neutral-800">Your Diet Plan</h2>
            </div>
            <Link to="/profile" className="text-sm text-primary-600 font-medium hover:text-primary-700 flex items-center gap-1">
              Adjust <ChevronRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="space-y-2.5">
            {generateDietPlan(
              profile.daily_calorie_goal,
              profile.goal,
              profile.dietary_preference
            ).map((meal) => (
              <div key={meal.mealType} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-neutral-50">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span className="text-base flex-shrink-0">
                    {meal.mealType === 'breakfast' ? '🌅' : meal.mealType === 'lunch' ? '☀️' : meal.mealType === 'dinner' ? '🌙' : '🍎'}
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-neutral-800">{meal.name}</div>
                    <div className="text-xs text-neutral-400 truncate">{meal.suggestedFoods.join(', ')}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2.5 flex-shrink-0">
                  <button
                    onClick={() => openPlanMealRecipe(meal)}
                    disabled={loadingPlanRecipe === meal.mealType}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white border border-primary-200 text-primary-700 hover:bg-primary-50 flex items-center gap-1 transition-colors"
                  >
                    <ChefHat className="w-3.5 h-3.5" />
                    {loadingPlanRecipe === meal.mealType ? 'Loading...' : 'Recipe'}
                  </button>
                  <div className="text-right min-w-[44px]">
                    <div className="text-sm font-semibold text-primary-600">{meal.targetCalories}</div>
                    <div className="text-xs text-neutral-400">kcal</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Today's meals */}
      <div className="card p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display font-semibold text-neutral-800">Today's Meals</h2>
          <Link to="/meals" className="text-sm text-primary-600 font-medium hover:text-primary-700">
            View all
          </Link>
        </div>

        {meals.length === 0 ? (
          <EmptyState
            icon={<UtensilsCrossed className="w-8 h-8" />}
            title="No meals logged yet"
            description="Start planning your day by adding foods to your meals."
            action={
              <Link to="/meals" className="btn-primary inline-flex items-center gap-2">
                <Plus className="w-4 h-4" /> Add Your First Meal
              </Link>
            }
          />
        ) : (
          <div className="space-y-3">
            {meals.map((meal) => {
              const mealCalories = meal.meal_items?.reduce((sum, item) => {
                return sum + item.food.calories * (Number(item.quantity) || 1);
              }, 0) ?? 0;
              return (
                <div key={meal.id} className="flex items-center justify-between p-3 rounded-xl bg-neutral-50 hover:bg-neutral-100 transition-colors">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center text-lg">
                      {meal.meal_type === 'breakfast' ? '🌅' :
                       meal.meal_type === 'lunch' ? '☀️' :
                       meal.meal_type === 'dinner' ? '🌙' : '🍎'}
                    </div>
                    <div>
                      <div className="font-medium text-neutral-800">{mealTypeLabel(meal.meal_type)}</div>
                      <div className="text-xs text-neutral-400">
                        {meal.meal_items?.length ?? 0} item{(meal.meal_items?.length ?? 0) !== 1 ? 's' : ''}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold text-neutral-800">{Math.round(mealCalories)}</div>
                    <div className="text-xs text-neutral-400">kcal</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {/* Suggested meal recipe modal */}
      {selectedRecipe && (
        <div
          className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-neutral-900/40 animate-fade-in"
          onClick={() => setSelectedRecipe(null)}
        >
          <div
            className="bg-white w-full md:max-w-lg md:rounded-2xl rounded-t-2xl max-h-[85vh] overflow-y-auto animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 bg-white border-b border-neutral-100 p-4 flex items-center justify-between z-10">
              <div className="min-w-0 pr-3">
                <h3 className="font-display font-bold text-neutral-800 truncate">{selectedRecipe.name}</h3>
                <p className="text-xs text-neutral-400">
                  {selectedRecipe.serving_size}
                  {selectedRecipe.readyInMinutes ? ` · ${selectedRecipe.readyInMinutes} min` : ''}
                </p>
              </div>
              <button
                onClick={() => setSelectedRecipe(null)}
                className="w-8 h-8 rounded-lg hover:bg-neutral-100 flex items-center justify-center flex-shrink-0"
              >
                <X className="w-5 h-5 text-neutral-500" />
              </button>
            </div>

            {selectedRecipe.image && (
              <div className="h-48 bg-neutral-100 overflow-hidden">
                <img src={selectedRecipe.image} alt={selectedRecipe.name} className="w-full h-full object-cover" />
              </div>
            )}

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-4 gap-2 text-center">
                <div className="bg-neutral-50 rounded-xl p-2.5">
                  <div className="font-bold text-neutral-800 text-sm">{selectedRecipe.calories}</div>
                  <div className="text-[10px] text-neutral-400">kcal</div>
                </div>
                <div className="bg-blue-50 rounded-xl p-2.5">
                  <div className="font-bold text-blue-700 text-sm">{selectedRecipe.protein}g</div>
                  <div className="text-[10px] text-blue-500">protein</div>
                </div>
                <div className="bg-amber-50 rounded-xl p-2.5">
                  <div className="font-bold text-amber-700 text-sm">{selectedRecipe.carbs}g</div>
                  <div className="text-[10px] text-amber-500">carbs</div>
                </div>
                <div className="bg-rose-50 rounded-xl p-2.5">
                  <div className="font-bold text-rose-700 text-sm">{selectedRecipe.fat}g</div>
                  <div className="text-[10px] text-rose-500">fat</div>
                </div>
              </div>

              <div>
                <h4 className="font-display font-semibold text-neutral-800 mb-2 flex items-center gap-1.5 text-sm">
                  <ChefHat className="w-4 h-4 text-primary-600" /> Ingredients
                </h4>
                {selectedRecipe.ingredients && selectedRecipe.ingredients.length > 0 ? (
                  <ul className="space-y-1.5">
                    {selectedRecipe.ingredients.map((ing, i) => (
                      <li key={i} className="text-sm text-neutral-600 flex items-start gap-2 bg-neutral-50 rounded-lg px-3 py-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-primary-500 mt-2 flex-shrink-0" />
                        <span>{ing}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-neutral-400">No ingredient list provided.</p>
                )}
              </div>

              <div>
                <h4 className="font-display font-semibold text-neutral-800 mb-2 flex items-center gap-1.5 text-sm">
                  <Clock className="w-4 h-4 text-primary-600" /> Instructions
                </h4>
                {selectedRecipe.steps && selectedRecipe.steps.length > 0 ? (
                  <ol className="space-y-2.5">
                    {selectedRecipe.steps.map((step, i) => (
                      <li key={i} className="flex gap-2.5">
                        <span className="flex-shrink-0 w-6 h-6 rounded-full bg-primary-600 text-white font-semibold flex items-center justify-center text-xs mt-0.5">
                          {i + 1}
                        </span>
                        <p className="text-sm text-neutral-600 leading-relaxed">{step}</p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm text-neutral-400">No step-by-step instructions available.</p>
                )}
              </div>

              <div className="flex gap-2 pt-2 border-t border-neutral-100">
                {selectedRecipe.sourceUrl && (
                  <a
                    href={selectedRecipe.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary flex items-center justify-center gap-1.5 text-sm"
                  >
                    <ExternalLink className="w-4 h-4" /> Source
                  </a>
                )}
                <button
                  onClick={() => {
                    quickLogBudgetMeal(selectedRecipe);
                    setSelectedRecipe(null);
                  }}
                  disabled={Boolean(loggedIds[selectedRecipe.spoonacular_id])}
                  className="btn-primary flex-1 text-sm"
                >
                  {loggedIds[selectedRecipe.spoonacular_id]
                    ? 'Logged to Today'
                    : `+ Log to ${mealTypeLabel(selectedMealType)}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
